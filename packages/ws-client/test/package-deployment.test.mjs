import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { objectPackage } from "./helpers/package-fixtures.mjs";

const prepare = fileURLToPath(new URL("../../dotnet/probes/HttpMapping/Cli/prepare-package.mjs", import.meta.url));
const run = promisify(execFile);

test("a package deployment pins both its inspected bytes and manifest and verifies an existing approval", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "btc-pinned-data-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "source.zip");
  const destination = join(dir, "component");
  const bytes = objectPackage();
  const digest = createHash("sha256").update(bytes).digest("hex");
  await writeFile(source, bytes);
  const pack = () => run(process.execPath, [prepare, source, destination]);
  assert.equal((await pack()).stdout.trim(), digest);
  assert.equal((await pack()).stdout.trim(), digest);
  const target = join(destination, "approved-packages", digest);
  assert.deepEqual(await readFile(join(target, "archive.zip")), bytes);
  assert.deepEqual(JSON.parse(await readFile(join(target, "manifest.json"), "utf8")), {
    sha256: digest,
    parts: [{ id: "pkg-one", type: "objects", url: "objects.zip", objectCount: 1, objectTypes: { "9007199254740993": "cost_center" } }],
  });
  await writeFile(join(target, "manifest.json"), "{}");
  await assert.rejects(pack(), (e) => /differs from verified bytes/.test(e.stderr));
});
