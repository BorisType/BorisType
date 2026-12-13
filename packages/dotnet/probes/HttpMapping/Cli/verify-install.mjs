// Opt-in acceptance on a disposable standalone HCM node. See README for the order of phases.
import assert from "node:assert/strict";
import { WshcmApi, WshcmClient, getBundledKestrelIdentity, provisionKestrelComponent } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
const connection = { host, port: Number(process.env.WSHCM_PORT || 80), overHttps: process.env.WSHCM_HTTPS === "true", username, password };
const client = new WshcmClient({ ...connection, transport: "kestrel" });
const api = new WshcmApi(client.createEvaluator());
const expected = await getBundledKestrelIdentity();
const phase = process.argv[2];
const base = (connection.overHttps ? "https://" : "http://") + host + ":" + connection.port + "/api/boristype/";
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");

async function legacy(route, data) {
  const response = await fetch(base + "v1/" + route, {
    method: data ? "POST" : "GET",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(data),
    redirect: "error",
  });
  assert.equal(response.status, 200);
  return response.json();
}

if (phase === "--stage" || phase === "--legacy") {
  let old;
  if (phase === "--legacy") {
    old = await legacy("status");
    assert.equal((await client.getTransportStatus()).registration, undefined);
  } else await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  await assert.rejects(api.systemInfo(), (e) => e.dispatched === false && /restart_required/.test(e.message));
  if (old) assert.deepEqual(await legacy("status"), old);
  else await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  console.log("Restart needed. The serving state is unchanged.");
} else if (["--hot", "--ready", "--upgrade"].includes(phase)) {
  let hot = phase === "--hot";
  if (hot) await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  if (phase === "--upgrade") {
    const before = await client.getTransportStatus();
    hot = before.registration === "hot";
    assert.notEqual(before.version, expected.version);
    const path = "x-local://data_local/bt-loader-test.txt";
    const upload = (method, options) => legacy("files", { method, path, options });
    const name = "test.txt";
    const { id } = await upload("UploadBegin", { kind: "file", name, files: [{ relative: name, size: 6 }] });
    try {
      await upload("UploadChunk", { id, offset: 0, data: "YWJj" });
      await assert.rejects(api.systemInfo(), (e) => e.dispatched === false && /activation_busy/.test(e.message));
      assert.deepEqual(await client.getTransportStatus(), before);
      assert.deepEqual(await upload("UploadChunk", { id, offset: 3, data: "ZGVm" }), { received: 6 });
    } finally {
      await upload("UploadCancel", { id });
    }
  }
  if (phase === "--ready") assert.equal((await client.getTransportStatus()).registration, "startup");
  assert.ok((await api.systemInfo()).summary.hcmVersion);
  const v1 = { ...expected, filesRoot: "x-local://" };
  assert.deepEqual(await legacy("status"), v1);
  assert.deepEqual(await client.getTransportStatus(), {
    ...v1,
    registration: hot ? "hot" : "startup",
    restart: hot ? "recommended" : "none",
    loaderApiVersion: 1,
  });
  for (const route of ["v1/status", "v2/status"]) {
    const response = await fetch(base + route, { redirect: "error" });
    assert.equal(response.status, 401);
    await response.body?.cancel();
  }
  assert.deepEqual(await provisionKestrelComponent(new WshcmClient(connection)), {
    status: "active",
    installedVersion: expected.version,
    installedBuildId: expected.buildId,
    changed: false,
  });
  console.log(phase, "Both status contracts and idempotent activation verified", expected);
} else throw new Error("Use --hot, --stage, --legacy, --ready or --upgrade");
