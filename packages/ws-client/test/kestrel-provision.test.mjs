import assert from "node:assert/strict";
import test from "node:test";
import { provisionKestrelComponent, getBundledKestrelIdentity } from "../build/hcm/runtime/kestrel.js";
import { installerFixture } from "./helpers/kestrel.mjs";

test("expired or denied provisioning removes the admission module without sending installer bytes", async () => {
  for (const config of [{ age: 121 }, { age: -1 }, { admin: false }]) {
    const { soap, files, uploads } = installerFixture(() => assert.fail("unexpected installation"), config);
    await assert.rejects(provisionKestrelComponent(soap), /admin|expired/i);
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
    const attempt = provisionKestrelComponent(soap);
    if (lost) await assert.rejects(attempt, /Unacknowledged publication/);
    else assert.equal((await attempt).installedBuildId, expected.buildId);
    assert.equal(stages, 1);
    assert.equal(uploads.length, 3);
    assert.equal(files.size, 0);
  }
});
