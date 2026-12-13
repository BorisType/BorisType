// Opt-in acceptance on a disposable standalone HCM node. See README for the order of phases.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WshcmApi, WshcmClient, getBundledKestrelIdentity, provisionKestrelComponent } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
const connection = { host, port: Number(process.env.WSHCM_PORT || 80), overHttps: process.env.WSHCM_HTTPS === "true", username, password };
const client = new WshcmClient({ ...connection, transport: "kestrel" });
const api = new WshcmApi(client.createEvaluator());
const expected = await getBundledKestrelIdentity();
const phase = process.argv[2];
const base = (connection.overHttps ? "https://" : "http://") + host + ":" + connection.port + "/api/boristype/v";
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");

async function legacyStatus() {
  const response = await fetch(base + "1/status", { headers: { authorization }, redirect: "error" });
  assert.equal(response.status, 200);
  return response.json();
}

if (phase === "--stage" || phase === "--legacy") {
  const old = phase === "--legacy" ? await legacyStatus() : undefined;
  await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  await assert.rejects(api.systemInfo(), (e) => e.dispatched === false && /restart_required/.test(e.message));
  if (old) assert.deepEqual(await legacyStatus(), old);
  await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  console.log("Restart needed. The serving state is unchanged.");
} else if (phase === "--hot" || phase === "--ready") {
  const hot = phase === "--hot";
  if (hot) await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  else assert.equal((await client.getTransportStatus()).runtime.registration, "startup");
  assert.ok((await api.systemInfo()).summary.hcmVersion);
  const { runtime, ...live } = await client.getTransportStatus();
  assert.deepEqual(live, { ...expected, filesRoot: "x-local://" });
  assert.equal(runtime.registration, hot ? "hot" : "startup");
  assert.equal(runtime.restart, hot ? "recommended" : "none");
  assert.equal(runtime.loader.active, runtime.loader.installed);
  assert.ok(runtime.loaded.includes(expected.version));
  if (expected.version === 1) {
    const old = await legacyStatus();
    assert.match(old.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(old, { ...live, version: old.version });
  }
  const response = await fetch(base + expected.version + "/status", { redirect: "error" });
  assert.equal(response.status, 401);
  await response.body?.cancel();
  assert.deepEqual(await provisionKestrelComponent(new WshcmClient(connection)), {
    status: "active",
    installedVersion: expected.version,
    installedBuildId: expected.buildId,
    changed: false,
  });
  console.log(phase, "Status and idempotent installation verified", live, runtime);
} else if (phase === "--alongside") {
  assert.ok(process.argv[3], "Pass a second checkout with a different SDK generation and the same loader");
  const other = await import(pathToFileURL(resolve(process.argv[3], "packages/ws-client/build/index.js")).href);
  const second = new other.WshcmClient({ ...connection, transport: "kestrel" });
  const target = await other.getBundledKestrelIdentity();
  assert.notEqual(target.version, expected.version);
  await client.initialize();
  await assert.rejects(second.getTransportStatus(), { statusCode: 404 });
  const path = "x-local://data_local/bt-loader-" + randomUUID() + ".txt";
  const upload = client.createEvaluator().directFileCall;
  const name = "file.txt";
  const { id } = await upload("UploadBegin", path, { kind: "file", name, files: [{ relative: name, size: 6 }] });
  try {
    await upload("UploadChunk", path, { id, offset: 0, data: "YWJj" });
    assert.ok((await new other.WshcmApi(second.createEvaluator()).systemInfo()).summary.hcmVersion);
    const chunk = { id, offset: 3, data: "ZGVm" };
    await assert.rejects(second.createEvaluator().directFileCall("UploadChunk", path, chunk), { statusCode: 404 });
    assert.deepEqual(await upload("UploadChunk", path, chunk), { received: 6 });
    for (const [sdk, identity] of [
      [client, expected],
      [second, target],
    ]) {
      const { version, buildId, runtime } = await sdk.getTransportStatus();
      assert.deepEqual({ version, buildId }, identity);
      for (const generation of [expected.version, target.version]) assert.ok(runtime.loaded.includes(generation));
    }
  } finally {
    await upload("UploadCancel", path, { id });
  }
  console.log("Two generations served during a single isolated upload", expected, target);
} else throw new Error("Use --hot, --stage, --legacy, --ready or --alongside <checkout>");
