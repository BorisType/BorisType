import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";

const name = "agent_2026-12-16.log";
function stand(data, kind = "file") {
  const bytes = Buffer.from(data);
  const calls = [];
  const api = new WshcmApi({
    eval: () => assert.fail("Expected direct File API"),
    async directFileCall(method, path, { parts, start, end }) {
      assert.equal(path, "x-local://Logs/");
      calls.push({ method, parts, start, end });
      if (!parts.length) return { kind: "directory", names: ["x.log", "file.xml", name, "../bad.log", "агент.log"] };
      assert.deepEqual(parts, [name]);
      if (method === "DownloadInfo") return { kind, size: bytes.length, modified: "now" };
      assert.equal(method, "DownloadChunk");
      assert.ok(end > start && end - start <= 65536);
      return { data: bytes.subarray(start, end).toString("base64") };
    },
  });
  return { logs: api.logs, calls };
}

test("list candidate log names and reject paths before IO", async () => {
  const { logs, calls } = stand("");
  for (const bad of ["../x.log", "a\\b.log", "a/b.log", "x.log:bad.log", "x%2flog.log", "x.txt", "\0.log", "x.log\n"])
    await assert.rejects(logs.read({ name: bad }));
  assert.equal(calls.length, 0);
  assert.deepEqual((await logs.list()).names, [name, "x.log", "агент.log"]);
  assert.deepEqual((await logs.list({ prefix: "agent" })).names, [name]);
  assert.equal(calls.length, 2);
  await assert.rejects(stand("", "link").logs.read({ name }), /regular/);
});
test("tail only reads a bounded suffix, filters literal substrings before limiting", async () => {
  const { logs, calls } = stand("other\n".repeat(40000) + "[a] 1\nха\n[a] 2\r\nother\n[a] 3\n");
  const page = await logs.read({ name, contains: "[a]", limit: 2 });
  assert.deepEqual(page.lines, ["[a] 2", "[a] 3"]);
  assert.equal(page.next, page.size);
  assert.equal(page.more, false);
  assert.equal(page.omitted, true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].start > 0);
});
test("resume by byte after the last match without losing blanks or consuming a read grant", async () => {
  const { logs } = stand("\ufeffя\n\n中\r\nend\n");
  const first = await logs.read({ name, cursor: 0, limit: 2 });
  assert.equal(first.next, 7);
  assert.equal(first.more, true);
  assert.deepEqual(first.lines, ["я", ""]);
  const last = await logs.read({ name, cursor: first.next });
  assert.deepEqual(last.lines, ["中", "end"]);
  assert.equal(last.more, false);
  assert.deepEqual((await logs.read({ name, cursor: last.next })).lines, []);
  assert.equal((await logs.read({ name, contains: "missing", cursor: 0 })).next, last.next);
  assert.deepEqual((await logs.read({ name, limit: 2 })).lines, ["中", "end"]);
});
test("empty file and EOF need no range request", async () => {
  const { logs, calls } = stand("");
  const result = await logs.read({ name });
  assert.deepEqual(result.lines, []);
  assert.equal(result.next, 0);
  assert.equal(calls.length, 1);
});
