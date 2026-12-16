// Exclusive disposable HCM with wt_data SQL store hook. Creates and removes a unique file and blob.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { WshcmClient, WshcmApi } from "../../build/index.js";
const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password);
const config = { host, username, password, port: 80, overHttps: false };
const soap = new WshcmClient({ ...config, transport: "soap" });
const http = new WshcmClient({ ...config, transport: "kestrel" });
const e = soap.createEvaluator(),
  direct = http.createEvaluator();
const url = "x-local://wt_data/__bt_resource_" + randomUUID() + ".bin";
const run = (code) => e.eval("var u='" + url + "';var f=UrlToFilePath(u);" + code + "return EncodeJson(true);");
let owned = false;
try {
  await soap.initialize();
  await e.initialize();
  await http.initialize();
  await run("if(FileExists(f)||UrlExists(u))throw 'Unexpected fixture collision';");
  owned = true;
  const inspect = async () => {
    const a = await new WshcmApi(e).inspectResource({ url, includeContent: true });
    const b = await new WshcmApi(direct).inspectResource({ url, includeContent: true });
    assert.deepEqual(a, b);
    return a;
  };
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
  console.log(diff.node, "SOAP and Kestrel: different, SQL only, hydrated, missing");
} finally {
  try {
    if (owned) await run("if(FileExists(f))DeleteFile(f);if(UrlExists(u))DeleteUrl(u);");
  } finally {
    await Promise.allSettled([e.close(), direct.close()]);
  }
}
