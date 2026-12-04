// On a disposable standalone node, run --stage, restart the node, then run --ready.
import assert from "node:assert/strict";
import { WshcmApi, WshcmClient, getBundledKestrelIdentity, provisionKestrelComponent } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
const connection = { host, port: Number(process.env.WSHCM_PORT || 80), overHttps: process.env.WSHCM_HTTPS === "true", username, password };
const client = new WshcmClient({ ...connection, transport: "kestrel" });
const api = new WshcmApi(client.createEvaluator());
const expected = await getBundledKestrelIdentity();
const phase = process.argv[2];
if (phase === "--stage") {
  await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  await assert.rejects(api.systemInfo(), (e) => e.dispatched === false && /restart_required/.test(e.message));
  const receipt = await provisionKestrelComponent(new WshcmClient(connection));
  assert.deepEqual(receipt, {
    status: "restart_required",
    installedVersion: expected.version,
    installedBuildId: expected.buildId,
    changed: false,
  });
  await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  console.log("Staged once on a clean node. A second preparation preserved the release; restart needed.");
} else if (phase === "--ready") {
  assert.deepEqual(await client.getTransportStatus(), { ...expected, filesRoot: "x-local://" });
  assert.ok((await api.systemInfo()).summary.hcmVersion);
  console.log("The restarted HCM node serves the packaged release", expected.version, expected.buildId);
} else throw new Error("Use --stage before restart or --ready after restart");
