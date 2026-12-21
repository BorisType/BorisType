import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";

const url = "x-local://wt_data/путь/%20 test.bin";
const bytes = (value) => ({ status: "ok", data: Buffer.from(value).toString("base64") });
function fixture(logical, physical) {
  return new WshcmApi({
    eval: () => assert.fail(),
    directPlatformCall: async (route, request) => {
      assert.equal(route, "resources/inspect");
      assert.deepEqual(request, { url });
      return JSON.stringify({ node: "wt1", logical, physical });
    },
  });
}
test("resource comparison preserves exact bytes, keeps content opt-in and never grants file edits", async () => {
  const api = fixture(bytes("\uFEFFё\r\n"), bytes("ё\r\n"));
  const info = await api.inspectResource({ url });
  assert.equal(info.sameBytes, false);
  assert.equal(info.logical.size, 7);
  assert.match(info.logical.sha256, /^[0-9a-f]{64}$/);
  assert.equal(info.logical.content, undefined);
  assert.equal(info.readToken, undefined);
  const result = await api.inspectResource({ url, includeContent: true });
  assert.equal(result.logical.content, "\uFEFFё\r\n");
  assert.equal(result.physical.content, undefined);
  const data = bytes([0, 255]);
  const binary = await fixture(data, data).inspectResource({ url, includeContent: true });
  assert.equal(binary.logical.encoding, "base64");
  assert.equal(binary.logical.content, "AP8=");
  assert.equal(binary.sameBytes, true);
});
test("empty, missing and unreadable resource data are distinct, malformed bytes fail", async () => {
  for (const status of ["missing", "unreadable", "too_large"]) {
    const api = fixture(bytes(""), { status });
    const result = await api.inspectResource({ url, includeContent: true });
    assert.equal(result.logical.size, 0);
    assert.equal(result.logical.content, "");
    assert.equal(result.sameBytes, null);
    assert.equal(result.physical.status, status);
  }
  await assert.rejects(fixture({ status: "ok", data: "!!" }, bytes("")).inspectResource({ url }));
});
test("only exact local resource URLs reach HCM", async () => {
  let calls = 0;
  const api = new WshcmApi({
    directPlatformCall: async () => {
      calls++;
      return JSON.stringify({ node: "wt", logical: bytes("x"), physical: bytes("x") });
    },
  });
  for (const url of [
    "https://example.org/a",
    "file:///etc/hosts",
    "x-local://wt",
    "x-local://wt/../foo",
    "x-local://wt//test",
    "x-local://wt/a\\b",
    "x-local://wt/a?b",
    "x-local://wt/a#b",
    "x-local://wt/NUL.txt",
    "x-local://wt/abc:stream",
    "x-local://wt/x\n",
  ])
    await assert.rejects(api.inspectResource({ url }));
  assert.equal(calls, 0);
  assert.equal((await api.inspectResource({ url })).sameBytes, true);
});

test("SOAP rejects resource inspection before contacting the storage provider", async () => {
  let calls = 0;
  const api = new WshcmApi({
    eval: async () => {
      calls++;
    },
  });
  await assert.rejects(api.inspectResource({ url }), /requires Kestrel/);
  assert.equal(calls, 0);
});
