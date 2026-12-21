import { InstallerSoap } from "../build/installer-soap.js";
import { WshcmClient, provisionKestrelComponent } from "../build/index.js";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import test from "node:test";
import { stageKestrelComponent, getBundledKestrelIdentity } from "../build/hcm/runtime/kestrel.js";
import { installerFixture } from "./helpers/kestrel.mjs";

test("expired or denied provisioning removes the admission module without sending installer bytes", async () => {
  for (const config of [{ age: 121 }, { age: -1 }, { admin: false }]) {
    const { soap, files, uploads } = installerFixture(() => assert.fail("unexpected installation"), config);
    await assert.rejects(stageKestrelComponent(soap), /admin|expired/i);
    assert.equal(uploads.length, 1);
    assert.doesNotMatch(uploads[0], /[A-Za-z0-9+/]{200}/);
    assert.equal(files.size, 0);
  }
});

test("fixed bootstrap is deleted before staging, even if the response is lost", async () => {
  const expected = await getBundledKestrelIdentity();
  assert.match(expected.transportId, /^[a-f0-9]{64}$/);
  for (const lost of [false, true]) {
    let stages = 0;
    const { soap, files, uploads } = installerFixture(({ transportId, buildId }) => {
      stages++;
      assert.deepEqual({ transportId, buildId }, expected);
      if (lost) throw new Error("Unacknowledged publication");
      return { status: "restart_required", installedTransportId: transportId, installedBuildId: buildId, changed: true };
    });
    const attempt = stageKestrelComponent(soap);
    if (lost) await assert.rejects(attempt, /Unacknowledged publication/);
    else assert.equal((await attempt).installedBuildId, expected.buildId);
    assert.equal(stages, 1);
    assert.equal(uploads.length, 3);
    assert.equal(files.size, 0);
  }
});

test("explicit provisioning uses SOAP once even with the default client in manual mode", async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const client = new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    username: "test",
    password: "test",
    overHttps: false,
    transportInstall: "manual",
  });
  let stages = 0;
  const { soap } = installerFixture(({ transportId, buildId }) => {
    stages++;
    return { status: "active", installedTransportId: transportId, installedBuildId: buildId, changed: true };
  });
  t.mock.method(InstallerSoap.prototype, "callMethod", soap.callMethod);
  assert.equal((await provisionKestrelComponent(client)).status, "active");
  assert.equal(stages, 1);
  assert.deepEqual(requests, ["/spxml_web/main.htm"]);
  assert.ok(client.createEvaluator().directFileCall);
});

test("installer never runs an unconfirmed upload or repeats it", async () => {
  for (const rejected of [false, "true", null, 1n]) {
    const calls = [];
    const session = {
      async initialize() {},
      async callMethod(_lib, method) {
        calls.push(method);
        return rejected;
      },
    };
    await assert.rejects(stageKestrelComponent(session), /rejected.*upload/);
    assert.deepEqual(calls, ["put_url_text_server", "drop_self"]);
  }
});
