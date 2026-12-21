import { DeploySession } from "../build/core/pushing/session.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";
import { getBundledKestrelIdentity } from "../../ws-client/build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const path = "x-local://data_local/test.txt";
const sha256 = "3".repeat(64);

async function fixture(t, handle) {
  const identity = await getBundledKestrelIdentity();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.url === transportPath + "/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity)));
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
  const connection = ["--host", "127.0.0.1", "--port", String(server.address().port)];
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

test("files edit sends one mutation with the requested hash and no read token", async (t) => {
  const edits = [{ oldText: "b", newText: "bb" }];
  const { calls, run, connection } = await fixture(t, ({ options }) => {
    if (options.expectedSha256 && options.expectedSha256 !== sha256)
      return { error: { code: "Conflict", message: "File does not match expectedSha256." } };
    return {
      status: options.dryRun ? "dry_run" : "applied",
      editsCount: 1,
      previousSha256: sha256,
      sha256: "4".repeat(64),
      ...(options.dryRun ? { content: "a\nbb" } : {}),
    };
  });
  const args = [...connection, "edit", path, "--edits", "-", "--json"];
  assert.equal(JSON.parse((await run(args, JSON.stringify(edits))).stdout).status, "applied");
  assert.equal(JSON.parse((await run([...args, "--dry-run", "--if-match", sha256], JSON.stringify(edits))).stdout).content, "a\nbb");
  await assert.rejects(
    run([...args, "--if-match", "7".repeat(64)], JSON.stringify(edits)),
    (e) => e.code === 1 && /conflict/i.test(e.stderr) && !e.stdout,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["EditTextJson", "EditTextJson", "EditTextJson"],
  );
  assert.deepEqual(
    calls.map((c) => c.options),
    [
      { edits, dryRun: false },
      { edits, dryRun: true, expectedSha256: sha256 },
      { edits, dryRun: false, expectedSha256: "7".repeat(64) },
    ],
  );
});

test("files write creates or overwrites in one call and forwards an explicit hash", async (t) => {
  const { calls, run, connection } = await fixture(t, ({ options }) =>
    options.expectedSha256 && options.expectedSha256 !== sha256
      ? { error: { code: "Conflict", message: "File does not match expectedSha256." } }
      : { bytesWritten: 8, sha256: "4".repeat(64) },
  );
  const args = ["write", path, "--from", "-", ...connection, "--json"];
  await run(args, "hello");
  await run([...args, "--overwrite"], "world");
  await run([...args, "--overwrite", "--if-match", sha256], "world");
  await assert.rejects(run([...args, "--overwrite", "--if-match", "6".repeat(64)], ""), (e) => e.code === 1 && /conflict/i.test(e.stderr));
  assert.deepEqual(
    calls.map((c) => c.options),
    [
      { content: "hello", mode: "create" },
      { content: "world", mode: "overwrite" },
      { content: "world", mode: "overwrite", expectedSha256: sha256 },
      { content: "", mode: "overwrite", expectedSha256: "6".repeat(64) },
    ],
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["WriteTextJson", "WriteTextJson", "WriteTextJson", "WriteTextJson"],
  );
  await assert.rejects(run([...args, "--if-match", sha256], ""), (e) => e.code === 1 && /overwrite/.test(e.stderr));
  assert.equal(calls.length, 4);
});

test("files requires a subcommand even with a JSON request on stdin", async (t) => {
  const { calls, run, connection } = await fixture(t, () => ({ entries: [] }));
  await assert.rejects(
    run(connection, JSON.stringify({ method: "list", input: { path } }) + "\n"),
    (e) => e.code === 1 && /Usage: btc files/.test(e.stderr),
  );
  assert.equal(calls.length, 0);
});

test("files read returns exact text and JSON metadata, and search retains its constraints", async (t) => {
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
  const json = await run(["read", path, "--start-line", "2", "--end-line", "2", ...connection, "--json"]);
  assert.deepEqual(JSON.parse(json.stdout), { apiVersion: 2, ...read });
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

test("a push with no transport uses direct upload once even when the reply is lost", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === transportPath + "/status") {
      return res.writeHead(200, { "x-boristype-transport": "1" }).end(JSON.stringify(liveTransport(identity)));
    }
    req.resume();
    res.destroy();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const dir = await mkdtemp(join(tmpdir(), "btc-default-push-"));
  const session = new DeploySession({
    https: false,
    host: "127.0.0.1",
    port: server.address().port,
    username: "fixture",
    password: "fixture",
  });
  t.after(async () => {
    await session.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "file.txt"), "hello");
  await session.initialize();
  await assert.rejects(session.push(dir), /socket hang up|network|ECONNRESET|request failed/i);
  assert.deepEqual(requests, [transportPath + "/status", transportPath + "/files"]);
});

test("files reject SOAP selected explicitly or in project config before connecting", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "btc-files-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.writeHead(503).end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  for (const [transport, args] of [
    ["kestrel", ["read", path, "--transport", "soap"]],
    ["soap", ["read", path]],
    ["soap", ["write", path, "--from", "nonexistent-file"]],
    ["soap", ["edit", path, "--edits", "invalid-json"]],
  ]) {
    await writeFile(join(cwd, "btconfig.properties"), `host=127.0.0.1\nport=${server.address().port}\ntransport=${transport}\n`);
    const result = await new Promise((done) =>
      execFile(process.execPath, [cli, "files", ...args], { cwd, timeout: 10000 }, (error, stdout, stderr) =>
        done({ error, stdout, stderr }),
      ),
    );
    assert.equal(result.error?.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /requires Kestrel|allowed choices are.*kestrel/i);
  }
  assert.equal(calls, 0);
});
