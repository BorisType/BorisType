import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";

const id = "9007199254740993",
  cacheId = "9007199254740994";
const row = { cacheId, siteId: "123", locale: "ru", memory: "different" };
const fixture = { node: "wt1", id, status: "inspected", code: "my_mode", useFcache: true, entries: [row] };
test("page cache identifies a specific entry and never derives a URL from arbitrary input", async () => {
  let calls = 0;
  const api = new WshcmApi({
    eval: () => assert.fail("Unexpected SOAP call"),
    directPlatformCall: async (route, input) => {
      assert.equal(route, "cache");
      assert.deepEqual(input, { kind: "page", id, evict: "" });
      return JSON.stringify(++calls === 1 ? fixture : { ...fixture, code: "../other" });
    },
  });
  const result = await api.cache.page({ id });
  assert.equal(result.refreshPath, "/_wt/my_mode?fcache=1");
  assert.equal(result.zone, "main");
  assert.deepEqual(result.entries, [row]);
  assert.equal((await api.cache.page({ id })).refreshPath, undefined);
  await assert.rejects(api.cache.page({ id, evict: 123 }));
  await assert.rejects(api.cache.page({ id, zone: "all" }));
  assert.equal(calls, 2);
});
test("cache actions address one ID, report uncertain outcomes and never retry", async () => {
  const calls = [];
  const api = new WshcmApi({
    eval: () => assert.fail(),
    directPlatformCall: async (route, req) => {
      assert.equal(route, "cache");
      calls.push(req);
      if (req.kind === "document") throw new Error("lost response");
      return JSON.stringify({ ...fixture, status: "evicted", entries: [{ ...row, memory: "missing" }] });
    },
  });
  assert.equal((await api.cache.page({ id, evict: cacheId })).status, "evicted");
  assert.equal((await api.cache.document({ id, refresh: true })).status, "unknown");
  await assert.rejects(api.cache.document({ id, refresh: "yes" }));
  assert.deepEqual(calls, [
    { kind: "page", id, evict: cacheId },
    { kind: "document", id, refresh: true },
  ]);
});
test("cache acknowledgements require matching identity and a verified readback", async () => {
  const api = new WshcmApi({ directPlatformCall: async () => JSON.stringify({ ...fixture, status: "evicted" }) });
  assert.equal((await api.cache.page({ id, evict: cacheId })).status, "unknown");
  await assert.rejects(api.cache.page({ id: cacheId }));
});

test("SOAP rejects inspections and reports cache changes as not attempted without dispatch", async () => {
  let calls = 0;
  const api = new WshcmApi({
    eval: async () => {
      calls++;
    },
  });
  await assert.rejects(api.cache.page({ id }), /requires Kestrel/);
  await assert.rejects(api.cache.document({ id }), /requires Kestrel/);
  for (const result of [await api.cache.page({ id, evict: cacheId }), await api.cache.document({ id, refresh: true })]) {
    assert.equal(result.status, "not_attempted");
    assert.equal(result.node, null);
    assert.equal(result.id, id);
    assert.match(result.error, /requires Kestrel/);
  }
  assert.equal(calls, 0);
});
