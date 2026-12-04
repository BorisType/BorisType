// Run on the deployment host after building @boristype/ws-client. The HTTP API has no operation for publishing approvals.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { inspectPackageArchive } from "../../../../ws-client/build/hcm/packages/archive.js";

const [source, destination, extra] = process.argv.slice(2);
if (!source || !destination || extra) throw new Error("Usage: node prepare-package.mjs <reviewed.zip> <component-package-directory>");
const root = join(resolve(destination), "approved-packages");
await mkdir(root, { recursive: true });
if (!(await lstat(root)).isDirectory()) throw new Error("Approval directory must be a physical directory");
const tmp = join(root, ".preparing-" + randomUUID());
await mkdir(tmp, { mode: 0o700 });
try {
  if (!(await lstat(source)).isFile()) throw new Error("Expected a regular package file");
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  const copy = join(tmp, "archive.zip");
  let hash;
  try {
    const info = await input.stat();
    if (!info.isFile() || info.size > 134217728) throw new Error("Expected a regular ZIP of up to 128 MiB");
    const digest = createHash("sha256");
    const out = await open(copy, "wx", 0o600);
    try {
      let size = 0;
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > 134217728) throw new Error("ZIP exceeds 128 MiB");
        digest.update(chunk);
        await out.writeFile(chunk);
      }
      if (size !== info.size) throw new Error("Source changed during packaging");
      hash = digest.digest("hex");
    } finally {
      await out.close();
    }
  } finally {
    await input.close();
  }
  const { packages } = await inspectPackageArchive(copy);
  if (packages.length > 10000 || packages.reduce((n, p) => n + p.objects.length, 0) > 10000)
    throw new Error("Package metadata limit exceeded");
  for (const p of packages) {
    if (
      p.type === "custom_file" &&
      (!/^x-local:\/\/custom\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\/?$/.test(p.baseUrl ?? "") ||
        p.baseUrl.split("/").some((segment) => segment === "." || segment === ".." || segment.endsWith(".")))
    )
      throw new Error("custom_file must have a safe destination below x-local://custom/");
  }
  const parts = packages.map((p) => ({
    id: p.id,
    type: p.type,
    url: p.url,
    objectCount: p.objects.length,
    objectTypes: Object.fromEntries(p.objects.map((o) => [o.id, o.type])),
  }));
  const manifest = JSON.stringify({ sha256: hash, parts });
  if (Buffer.byteLength(manifest) > 16 * 1024 * 1024) throw new Error("Package manifest too large");
  await writeFile(join(tmp, "manifest.json"), manifest, { flag: "wx", mode: 0o600 });
  const deployment = join(root, hash);
  try {
    await rename(tmp, deployment);
  } catch (err) {
    if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(err.code)) throw err;
    if (
      !(await lstat(deployment)).isDirectory() ||
      !(await lstat(join(deployment, "archive.zip"))).isFile() ||
      !(await lstat(join(deployment, "manifest.json"))).isFile() ||
      createHash("sha256")
        .update(await readFile(join(deployment, "archive.zip")))
        .digest("hex") !== hash ||
      (await readFile(join(deployment, "manifest.json"), "utf8")) !== manifest
    )
      throw new Error("Existing packaged approval differs from verified bytes");
  }
  console.log(hash);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
