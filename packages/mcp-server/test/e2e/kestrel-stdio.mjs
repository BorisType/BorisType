// Destructive opt-in acceptance. Use only an exclusive disposable Docker node.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { getBundledKestrelIdentity, WshcmClient } from "@boristype/ws-client";
import { localStand } from "./stand.mjs";

const [flag, checkout] = process.argv.slice(2);
assert.ok(flag === "--restart-container" && checkout, "Pass --restart-container <second checkout with loader v4>");
const next = await import(pathToFileURL(resolve(checkout, "packages/ws-client/build/index.js")).href);
const first = await getBundledKestrelIdentity();
const second = await next.getBundledKestrelIdentity();
assert.notEqual(second.transportId, first.transportId);

const stand = localStand();
const helpers = stand.evaluators();
const old = stand.createClient({ args: ["--transport-install", "auto"] });
const newer = stand.createClient({ args: ["--transport-install", "auto"], entry: resolve(checkout, "packages/mcp-server/build/cli.js") });
const docker = (cmd) => execFileSync("docker", [cmd, stand.container], { timeout: 60000 });

async function ready() {
  assert.equal(localStand().host, stand.host, "Docker reassigned the HCM address");
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const res = await fetch("http://" + stand.host + "/default", { signal: AbortSignal.timeout(2000) }).catch(() => null);
    await res?.body?.cancel();
    if (res?.status === 200) return;
    await delay(1000);
  }
  assert.fail("HCM did not come up");
}

async function call({ client }, name, input = {}) {
  const result = await client.callTool({ name: "wshcm_" + name, arguments: input }, { timeout: 60000 });
  assert.notEqual(result.isError, true, name);
  if (name !== "delete_file") return JSON.parse(result.content[0].text);
}

async function verify(registration) {
  for (const [session, identity] of [
    [old, first],
    [newer, second],
  ]) {
    const { status, transportId, buildId, runtime } = await call(session, "runtime_status");
    assert.equal(status, "active");
    assert.deepEqual({ transportId, buildId }, identity);
    assert.deepEqual(runtime.loader, { active: 4, installed: 4 });
    assert.equal(runtime.registration, registration);
    assert.equal(runtime.restart, registration === "hot" ? "recommended" : "none");
    for (const gen of [first, second]) assert.ok(runtime.installed.includes(gen.transportId));
    // Startup discovers both manifests, but loads each handler on its first request.
    assert.ok(runtime.loaded.includes(transportId));
    if (session === newer) assert.ok(runtime.loaded.includes(first.transportId));
    assert.deepEqual((await call(session, "xquery", { query: "sql:SELECT 42 AS answer" })).rows, [{ answer: 42 }]);
    assert.deepEqual(await call(session, "execute", { code: "return 42;" }), { ok: true, value: 42 });
  }
  console.log(registration, first.transportId, second.transportId);
}

async function transfer() {
  const sdk = new WshcmClient({
    host: stand.host,
    port: 80,
    overHttps: false,
    username: process.env.WSHCM_E2E_USERNAME,
    password: process.env.WSHCM_E2E_PASSWORD,
    transportInstall: "manual",
  });
  const upload = sdk.createEvaluator().directFileCall;
  const name = "bt-stdio-" + randomUUID() + ".txt";
  const path = "x-local://data_local/" + name;
  const { id } = await upload("UploadBegin", path, { name, kind: "file", files: [{ relative: name, size: 6 }] });
  try {
    await upload("UploadChunk", path, { id, offset: 0, data: "YWJj" });
    assert.ok((await call(newer, "get_system_info")).summary.hcmVersion);
    await upload("UploadChunk", path, { id, offset: 3, data: "ZGVm" });
    await upload("UploadFinish", path, { id });
  } catch (error) {
    await upload("UploadCancel", path, { id });
    throw error;
  }
  try {
    assert.equal((await call(old, "read_file", { path })).content, "abcdef");
  } finally {
    await call(old, "delete_file", { path });
  }
}

try {
  docker("stop");
  try {
    for (const { client, transport } of [old, newer]) {
      await client.connect(transport);
      assert.ok((await client.listTools()).tools.some((t) => t.name === "wshcm_execute"));
    }
  } finally {
    docker("start");
  }
  await ready();
  for (const session of [old, newer]) assert.equal((await call(session, "runtime_status")).status, "missing");
  assert.ok((await call(old, "get_system_info")).summary.hcmVersion);
  await transfer();
  assert.deepEqual(stand.evaluators(), helpers);
  await verify("hot");
  docker("restart");
  await ready();
  await verify("startup");
} finally {
  await Promise.all([old.client.close(), newer.client.close()]);
}
assert.deepEqual(stand.evaluators(), helpers);
