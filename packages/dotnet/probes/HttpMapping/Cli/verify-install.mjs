// Opt-in acceptance on a disposable standalone HCM node. See README for the order of phases.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WshcmApi, WshcmClient, getBundledKestrelIdentity, provisionKestrelComponent } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
const connection = { host, port: Number(process.env.WSHCM_PORT || 80), overHttps: process.env.WSHCM_HTTPS === "true", username, password };
const client = new WshcmClient(connection);
const api = new WshcmApi(client.createEvaluator());
const expected = await getBundledKestrelIdentity();
const phase = process.argv[2];
const base = (connection.overHttps ? "https://" : "http://") + host + ":" + connection.port + "/api/boristype/";
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");

async function legacyStatus() {
  const response = await fetch(base + "v1/status", { headers: { authorization }, redirect: "error" });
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
  assert.ok(runtime.loaded.includes(expected.transportId));
  const response = await fetch(base + "builds/" + expected.transportId + "/status", { redirect: "error" });
  assert.equal(response.status, 401);
  await response.body?.cancel();
  assert.deepEqual(await provisionKestrelComponent(new WshcmClient(connection)), {
    status: "active",
    installedTransportId: expected.transportId,
    installedBuildId: expected.buildId,
    changed: false,
  });
  console.log(phase, "Status and idempotent installation verified", live, runtime);
} else if (phase === "--upgraded") {
  assert.ok(process.argv[3], "Pass a built checkout for the previously installed v2 generation");
  const old = await import(pathToFileURL(resolve(process.argv[3], "packages/ws-client/build/index.js")).href);
  const { transportId } = await old.getBundledKestrelIdentity();
  assert.match(transportId, /^[0-9a-f]{64}$/);
  assert.notEqual(transportId, expected.transportId);
  async function checkLoader() {
    const { runtime } = await client.getTransportStatus();
    assert.deepEqual(runtime.loader, { active: 3, installed: 3 });
    assert.equal(runtime.registration, "startup");
    assert.equal(runtime.restart, "none");
    assert.ok(runtime.installed.includes(transportId));
    assert.ok(!runtime.loaded.includes(transportId));
    assert.ok(runtime.loaded.includes(expected.transportId));
  }
  await checkLoader();
  const path = "x-local://data_local/bt-upgrade-" + randomUUID() + ".txt";
  for (const route of ["status", "files"]) {
    const write = route === "files";
    const response = await fetch(base + "builds/" + transportId + "/" + route, {
      method: write ? "POST" : "GET",
      headers: { authorization, "content-type": "application/json" },
      body: write ? JSON.stringify({ method: "WriteTextJson", path, options: { mode: "create", content: "unexpected" } }) : undefined,
      redirect: "error",
    });
    await response.body?.cancel();
    assert.equal(response.status, 409);
    assert.equal(response.headers.get("X-BorisType-Error"), "incompatible-transport");
    assert.equal(response.headers.get("X-BorisType-Dispatch"), "not-attempted");
  }
  const info = await client.createEvaluator().directFileCall("InfoJson", path, {});
  assert.equal(info.error?.code, "FileNotFound");
  const rpc = await fetch(base + "../spxml/CallMethod", {
    method: "POST",
    headers: { authorization, "content-type": "application/vnd.boristype.call.v1+json", "X-BorisType-Generation": transportId },
    body: "{}",
    redirect: "error",
  });
  await rpc.body?.cancel();
  assert.equal(rpc.status, 404);
  const previous = new old.WshcmClient(connection);
  // The v2 SDK only accepts active and restart_required receipts.
  await assert.rejects(previous.installKestrel(), (error) => error.issues?.some((issue) => issue.path[0] === "status"));
  await assert.rejects(previous.initialize(), { statusCode: 409 });
  await checkLoader();
  console.log("Loader v3 rejected the installed v2 generation and its reactivation");
} else if (phase === "--alongside") {
  assert.ok(process.argv[3], "Pass a second checkout with a different SDK generation and the same loader");
  const other = await import(pathToFileURL(resolve(process.argv[3], "packages/ws-client/build/index.js")).href);
  const second = new other.WshcmClient({ ...connection, transport: "kestrel" });
  const target = await other.getBundledKestrelIdentity();
  assert.notEqual(target.transportId, expected.transportId);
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
      const { transportId, buildId, runtime } = await sdk.getTransportStatus();
      assert.deepEqual({ transportId, buildId }, identity);
      for (const generation of [expected.transportId, target.transportId]) assert.ok(runtime.loaded.includes(generation));
    }
  } finally {
    await upload("UploadCancel", path, { id });
  }
  console.log("Two generations served during a single isolated upload", expected, target);
} else throw new Error("Use --hot, --stage, --legacy, --ready, --upgraded <v2 checkout> or --alongside <checkout>");
