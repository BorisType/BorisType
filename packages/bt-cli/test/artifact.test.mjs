import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openPromise } from "yauzl";

async function project(t) {
  const cwd = await mkdtemp(join(tmpdir(), "btc-artifact-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const dist = join(cwd, "dist");
  const artifact = join(cwd, "artifact");
  await mkdir(dist);
  await mkdir(artifact);
  const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [cli, "artifact", ...args], { cwd, timeout: 15000 });
  return { dist, artifact, run };
}

async function readArchive(artifact) {
  const zip = await openPromise(join(artifact, "main.zip"));
  const entries = new Map();
  for await (const entry of zip.eachEntry()) {
    assert.ok(!entries.has(entry.fileName), `duplicate ZIP entry: ${entry.fileName}`);
    const bytes = await buffer(await zip.openReadStreamPromise(entry));
    entries.set(entry.fileName, { bytes, method: entry.compressionMethod, mode: entry.externalFileAttributes >>> 16 });
  }
  return entries;
}

test("btc artifact preserves the dist layout, hidden files, binary data and nested empty directories", async (t) => {
  const { dist, artifact, run } = await project(t);
  const component = join(dist, "components", "тест[1]");
  const bytes = Buffer.from([0, 255, 13, 10, 128]);
  await mkdir(join(component, "empty"), { recursive: true });
  await writeFile(join(component, ".data"), bytes);
  await writeFile(join(dist, "main.xml"), "<root/>");
  await writeFile(join(artifact, "previous.zip"), "old");

  await run();
  const entries = await readArchive(artifact);
  assert.deepEqual([...entries.keys()].sort(), [
    "components/тест[1]/",
    "components/тест[1]/.data",
    "components/тест[1]/empty/",
    "main.xml",
  ]);
  assert.deepEqual(entries.get("components/тест[1]/.data").bytes, bytes);
  assert.equal(entries.get("main.xml").bytes.toString(), "<root/>");
  assert.equal(entries.get("main.xml").method, 8);
  assert.equal(await readFile(join(artifact, "previous.zip"), "utf8"), "old");

  await rm(join(dist, "components"), { recursive: true });
  await run("--clean");
  assert.deepEqual([...(await readArchive(artifact)).keys()], ["main.xml"]);
  await assert.rejects(readFile(join(artifact, "previous.zip")), { code: "ENOENT" });
});

test(
  "btc artifact expands top-level directory links and preserves nested links and executable bits",
  { skip: process.platform === "win32" },
  async (t) => {
    const { dist, artifact, run } = await project(t);
    await mkdir(join(dist, "wt"));
    await writeFile(join(dist, "run"), "command", { mode: 0o755 });
    await symlink("../run", join(dist, "wt", "link"));
    await symlink("wt", join(dist, "alias"));
    await symlink(".", join(dist, "wt", "self"));
    await run();
    const entries = await readArchive(artifact);
    assert.equal(entries.get("wt/link").mode & 0o170000, 0o120000);
    assert.equal(entries.get("wt/link").bytes.toString(), "../run");
    assert.equal(entries.get("alias/link").bytes.toString(), "../run");
    assert.equal(entries.get("wt/self").bytes.toString(), ".");
    assert.ok(entries.get("run").mode & 0o100);
  },
);

test("btc artifact fails when main.zip cannot be written", async (t) => {
  const { dist, artifact, run } = await project(t);
  await writeFile(join(dist, "main.xml"), "<root/>");
  await mkdir(join(artifact, "main.zip"));
  await assert.rejects(run(), { code: 1 });
});
