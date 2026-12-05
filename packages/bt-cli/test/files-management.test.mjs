import { getBundledKestrelIdentity } from "../../ws-client/build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const path = "x-local://data_local/test.txt";
const sha256 = "3".repeat(64);

async function fixture(t, handle) {
  const identity = await getBundledKestrelIdentity();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/api/boristype/v1/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify({ filesRoot: "x-local://", ...identity }));
    }
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const input = JSON.parse(Buffer.concat(chunks));
    calls.push(input);
    res.setHeader("X-BorisType-Files", "1");
    res.end(JSON.stringify({ apiVersion: 2, ...handle(input) }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const connection = ["--transport", "kestrel", "--host", "127.0.0.1", "--port", String(server.address().port)];
  function run(args, stdin = "") {
    return new Promise((resolve, reject) => {
      const proc = execFile(process.execPath, [cli, "files", ...args], { timeout: 10000 }, (error, stdout, stderr) =>
        error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }),
      );
      proc.stdin.end(stdin);
    });
  }
  return { run, calls, connection };
}

test("file edit joins consecutive read grants and rejects a changed version before mutation", async (t) => {
  let secondHash = sha256;
  const { calls, run, connection } = await fixture(t, ({ method, options }) => {
    if (method === "EditJson")
      return {
        status: "dry_run",
        editsCount: 1,
        previousSha256: sha256,
        sha256: "4".repeat(64),
        content: "a\nbb",
      };
    const next = options.startLine === 2;
    return {
      content: next ? "b" : "a\n",
      sha256: next ? secondHash : sha256,
      bom: true,
      startLine: next ? 2 : 1,
      endLine: next ? 2 : 1,
      totalLines: 2,
      startOffset: next ? 2 : 0,
      endOffset: next ? 3 : 2,
      totalLength: 3,
    };
  });
  const edits = [{ oldText: "b", newText: "bb" }];
  const args = [...connection, "edit", path, "--edits", "-", "--dry-run", "--if-match", sha256, "--json"];
  assert.equal(JSON.parse((await run(args, JSON.stringify(edits))).stdout).content, "a\nbb");
  assert.deepEqual(
    calls.map((c) => c.method),
    ["ReadJson", "ReadJson", "EditJson"],
  );
  assert.deepEqual(calls[2].options, { edits, dryRun: true, expectedSha256: sha256, allowedRanges: [{ start: 0, end: 3 }] });
  secondHash = "7".repeat(64);
  await assert.rejects(run(args, JSON.stringify(edits)), (e) => e.code === 1 && /changed|conflict/i.test(e.stderr) && !e.stdout);
  assert.deepEqual(
    calls.slice(3).map((c) => c.method),
    ["ReadJson", "ReadJson"],
  );
});

test("files write uses create by default and checks the original byte hash on explicit overwrite", async (t) => {
  const { calls, run, connection } = await fixture(t, ({ method }) =>
    method === "WriteJson"
      ? { bytesWritten: 8, sha256: "4".repeat(64) }
      : {
          content: "",
          sha256,
          bom: true,
          startLine: 1,
          endLine: 1,
          totalLines: 1,
          startOffset: 0,
          endOffset: 0,
          totalLength: 0,
        },
  );
  const args = ["write", path, "--from", "-", ...connection, "--json"];
  await run(args, "hello");
  await run([...args, "--overwrite"], "world");
  assert.deepEqual(
    calls.map((c) => c.options),
    [{ content: "hello", mode: "create" }, {}, { content: "world", mode: "overwrite", expectedSha256: sha256 }],
  );
  await assert.rejects(
    run([...args, "--overwrite", "--if-match", "6".repeat(64)], ""),
    (e) => e.code === 1 && /hash|sha256|conflict/i.test(e.stderr),
  );
  assert.equal(calls.at(-1).method, "ReadJson");
});

test("files read returns exact text, JSONL keeps its tokens, and search retains its constraints", async (t) => {
  const read = {
    content: "Я\r\n",
    sha256,
    bom: true,
    startLine: 2,
    endLine: 2,
    totalLines: 3,
    startOffset: 1,
    endOffset: 4,
    totalLength: 4,
  };
  const search = {
    matches: [{ path: "test.txt", line: 1, column: 1, text: "Я" }],
    stats: { visitedEntries: 10, filesRead: 2, readBytes: 123 },
    limitReason: "entries",
    skipped: { links: 1, depth: 0, tooLarge: 0, binary: 0, invalidEncoding: 0, longLines: 0, ioErrors: 0 },
  };
  const { run, calls, connection } = await fixture(t, ({ method }) => (method === "ReadJson" ? read : search));
  assert.equal((await run(["read", path, "--start-line", "2", "--end-line", "2", ...connection])).stdout, "Я\r\n");
  assert.deepEqual(calls[0].options, { startLine: 2, endLine: 2 });
  const jsonl = await run(connection, JSON.stringify({ method: "read", input: { path, startLine: 2, endLine: 2 } }) + "\n");
  assert.ok(JSON.parse(jsonl.stdout).readToken);
  const root = "x-local://data_local/";
  const found = await run([
    "search",
    root,
    "--glob",
    "*.txt",
    "--exclude",
    "vendor/**",
    "--query",
    "Я",
    "--max-entries",
    "10",
    "--json",
    ...connection,
  ]);
  assert.deepEqual(JSON.parse(found.stdout), { root, apiVersion: 2, ...search });
  assert.deepEqual(calls.at(-1).options, { pattern: "*.txt", excludePatterns: ["vendor/**"], query: "Я", maxEntries: 10 });
});
