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

test("oversized lines are omitted as a whole even across UTF-8 boundaries", async () => {
  const { logs } = stand("中".repeat(45000) + "\nlast\r\n");
  const tail = await logs.read({ name });
  assert.deepEqual(tail.lines, ["last"]);
  assert.equal(tail.omitted, true);
  const seen = [];
  let cursor = 0;
  for (let i = 0; i < 4; i++) {
    const page = await logs.read({ name, cursor });
    assert.ok(page.next > cursor);
    assert.equal(page.omitted, true);
    seen.push(...page.lines);
    cursor = page.next;
    if (!page.more) break;
  }
  assert.deepEqual(seen, ["last"]);
  const long = await stand("中".repeat(30000)).logs.read({ name });
  assert.deepEqual(long.lines, []);
  assert.equal(long.next, long.size);
  await assert.rejects(stand([255, 10]).logs.read({ name }), /utf-8/i);
});

test("hide credential lines and terminal controls before matching, even for a cursor inside a secret", async () => {
  const { logs } = stand(
    'Authorization: Bearer private\n{"password":"private"}\n/api?access_token=private\nCookie: session=private\n\u001b[31mnormal\u001b[0m\n',
  );
  const result = await logs.read({ name });
  assert.deepEqual(result.lines, ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "normal"]);
  assert.deepEqual((await logs.read({ name, cursor: 22, contains: "private" })).lines, []);
  for (const bad of ["NUL.log", "COM1.log", "CON.log"]) await assert.rejects(logs.read({ name: bad }));
});

test("follow waits for complete records, detects replacement, truncation and the next dated file", async () => {
  const files = new Map([[name, Buffer.from("one\npartial")]]);
  const api = new WshcmApi({
    eval: () => assert.fail("expected direct read"),
    async directFileCall(method, root, { parts, start, end }) {
      if (!parts.length) return { kind: "directory", names: [...files.keys()] };
      const b = files.get(parts[0]);
      return method === "DownloadInfo"
        ? { kind: "file", size: b.length, modified: "now" }
        : { data: b.subarray(start, end).toString("base64") };
    },
  });
  const stop = new AbortController();
  const stream = api.logs.follow({ name }, stop.signal);
  const read = async () => (await stream.next()).value;
  assert.deepEqual((await read()).lines, ["one"]);
  files.set(name, Buffer.from("one\npartial done\n"));
  assert.deepEqual((await read()).lines, ["partial done"]);
  files.set(name, Buffer.from("replacement, same name\n"));
  const replacement = await read();
  assert.equal(replacement.rotation, "replaced");
  assert.deepEqual(replacement.lines, ["replacement, same name"]);
  files.set(name, Buffer.from("x\n"));
  assert.equal((await read()).rotation, "truncated");
  files.set("agent_other_2026-12-17.log", Buffer.from("wrong\n"));
  files.set("agent_2026-12-17.log", Buffer.from("new day\n"));
  const next = await read();
  assert.equal(next.rotation, "date");
  assert.deepEqual(next.lines, ["new day"]);
  stop.abort();
  assert.equal((await stream.next()).done, true);
});
