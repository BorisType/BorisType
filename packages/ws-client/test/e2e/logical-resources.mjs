// Exclusive disposable HCM with wt_data SQL store hook. Creates and removes a unique file and blob.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { WshcmClient, WshcmApi } from "../../build/index.js";
const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password);
const http = new WshcmClient({ host, username, password, port: 80, overHttps: false, transport: "kestrel", transportInstall: "manual" });
const e = http.createEvaluator();
const api = new WshcmApi(e);
const url = "x-local://wt_data/__bt_resource_" + randomUUID() + ".bin";
const run = (code) => e.eval("var u='" + url + "';var f=UrlToFilePath(u);" + code + "return EncodeJson(true);");
let owned = false;
try {
  await http.initialize();
  await run("if(FileExists(f)||UrlExists(u))throw 'Unexpected fixture collision';");
  owned = true;
  const inspect = () => api.inspectResource({ url, includeContent: true });
  await run("PutFileData(f,'disk');PutUrlData(u,Base64Decode('AAEC/w=='));");
  const diff = await inspect();
  assert.equal(diff.logical.content, "AAEC/w==");
  assert.equal(diff.physical.sha256, createHash("sha256").update("disk").digest("hex"));
  assert.equal(diff.sameBytes, false);
  await run("DeleteFile(f);");
  const only = await inspect();
  assert.equal(only.physical.status, "missing");
  assert.equal(only.logical.content, "AAEC/w==");
  assert.equal(only.sameBytes, null);
  await run("DeleteUrl(u);PutFileData(f,'disk');");
  assert.equal((await inspect()).sameBytes, true);
  await run("DeleteFile(f);");
  assert.equal((await inspect()).logical.content, "disk");
  await run("DeleteUrl(u);");
  const missing = await inspect();
  assert.equal(missing.logical.status, "missing");
  assert.equal(missing.physical.status, "missing");
  console.log(diff.node, "Kestrel: different, SQL only, hydrated, missing");
} finally {
  try {
    if (owned) await run("if(FileExists(f))DeleteFile(f);if(UrlExists(u))DeleteUrl(u);");
  } finally {
    const closed = await e.close();
    if (owned) assert.ok(closed, "Failed to remove the fixture evaluator");
  }
}
