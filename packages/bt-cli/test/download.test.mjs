import { kestrelServer } from "./kestrel-server.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

test("btc download uses project connection settings, saves binary bytes, and reports a missing source", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "btc-download-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let reads = 0;
  const server = kestrelServer((_, route, res) => {
    assert.equal(route, "files");
    const reply = [{ kind: "file", size: 2, modified: "v1" }, { data: "AP8=" }, { kind: "file", size: 2, modified: "v1" }, null][reads++];
    if (reply === null) res.statusCode = 404;
    return reply;
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => new Promise((done) => server.close(done)));
  await writeFile(join(cwd, "btconfig.properties"), "transport=kestrel\nhost=127.0.0.1\nport=" + server.address().port + "\n");
  const run = (out) =>
    promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL("../build/index.js", import.meta.url)), "download", "x-local://wt/example.bin", out],
      { cwd },
    );
  assert.equal(JSON.parse((await run("copy.bin")).stdout).bytes, 2);
  assert.deepEqual(await readFile(join(cwd, "copy.bin")), Buffer.from([0, 255]));
  await assert.rejects(run("missing.bin"), (error) => error.code === 1 && /HTTP 404/.test(error.stderr));
  assert.equal(reads, 4);
});
