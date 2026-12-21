import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { WshcmApi } from "../build/index.js";

test("one API can change a different file while a move protects both of its URLs", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const calls = [];
  const api = new WshcmApi({
    async directFileCall(method, path) {
      calls.push([method, path]);
      if (method === "MoveJson") {
        await promise;
        throw new Error("move failed");
      }
      return { apiVersion: 2, deleted: true };
    },
  });
  const [a, b, c] = ["x-local://a", "x-local://b", "x-local://c"];
  const failed = assert.rejects(api.files.move({ source: a, destination: b }), /move failed/);
  const deleting = [a, b, c].map((path) => api.files.delete({ path }));
  await setImmediate();
  const early = calls.slice();
  resolve();
  await Promise.all([failed, ...deleting]);
  assert.deepEqual(
    new Set(early),
    new Set([
      ["MoveJson", a],
      ["DeleteJson", c],
    ]),
  );
  assert.equal(calls.length, 4);
});

test("object reads and writes share an ID queue, independent IDs can finish first", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const calls = [];
  const api = new WshcmApi({
    async directObjectRead(operation, { id }) {
      calls.push([operation, id]);
      await promise;
      return JSON.stringify({ ok: true, id, formUrl: "x-local://wtv/x.xmd", root: "x", xml: "<x/>", schemaXml: "<form/>" });
    },
    async directPlatformCall(route, { mode, id }) {
      calls.push([mode, id]);
      return JSON.stringify({ ok: true, id, mode, deleteStatus: "deleted" });
    },
  });
  const read = api.objects.get({ id: "1" });
  const same = api.objects.trashById({ id: "1" });
  const other = api.objects.trashById({ id: "2" });
  await setImmediate();
  const early = calls.slice();
  resolve();
  const [snapshot] = await Promise.all([read, same, other]);
  assert.deepEqual(
    new Set(early),
    new Set([
      ["get_object", "1"],
      ["trash", "2"],
    ]),
  );
  assert.deepEqual(calls.at(-1), ["trash", "1"]);
  await assert.rejects(api.objects.delete({ id: "1", readToken: snapshot.readToken }), /ReadRequired/);
});

test("a directory change waits for every preceding file and fences later work even if it fails", async () => {
  const a = Promise.withResolvers();
  const b = Promise.withResolvers();
  const directory = Promise.withResolvers();
  const calls = [];
  const api = new WshcmApi({
    async directFileCall(method, path) {
      calls.push(path);
      if (method === "CreateDirectoryJson") {
        await directory.promise;
        throw new Error("directory failed");
      }
      if (path === "x-local://a") await a.promise;
      if (path === "x-local://b") await b.promise;
      return { apiVersion: 2, deleted: true };
    },
  });
  const first = api.files.delete({ path: "x-local://a" });
  const second = api.files.delete({ path: "x-local://b" });
  const failed = assert.rejects(api.files.mkdir({ path: "x-local://dir" }), /directory failed/);
  const later = api.files.delete({ path: "x-local://dir/file" });
  a.resolve();
  await first;
  await setImmediate();
  assert.deepEqual(calls, ["x-local://a", "x-local://b"]);
  b.resolve();
  await second;
  await setImmediate();
  assert.deepEqual(calls, ["x-local://a", "x-local://b", "x-local://dir"]);
  directory.resolve();
  await Promise.all([failed, later]);
  assert.equal(calls.at(-1), "x-local://dir/file");
});
