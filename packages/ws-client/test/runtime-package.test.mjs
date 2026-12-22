import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { inspectArchive } from "../../../tools/release.mjs";

test("real npm archive carries verified runtime assets and resolves them from the extracted SDK", { timeout: 60_000 }, async () => {
  const packageRoot = fileURLToPath(new URL("../", import.meta.url));
  const temporary = await mkdtemp(join(packageRoot, ".pack-smoke-"));
  try {
    const pnpm = process.env.npm_execpath;
    assert.ok(pnpm, "Run archive verification via pnpm test");
    const nodeScript = /\.[cm]?js$/i.test(pnpm);
    const archive = join(temporary, "ws-client.tgz");
    execFileSync(
      nodeScript ? process.execPath : pnpm,
      [...(nodeScript ? [pnpm] : []), "pack", "--out", archive, "--config.ignore-scripts=true"],
      { cwd: packageRoot, timeout: 30_000, stdio: "pipe" },
    );
    const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split("\n");
    for (const entry of entries) assert.match(entry, /^package\/(?:build\/|resources\/|package\.json$|README\.md$|LICENSE(?:\.md)?$)/);
    execFileSync("tar", ["-xzf", archive, "-C", temporary]);
    const extracted = join(temporary, "package");
    const resources = await readdir(join(extracted, "resources"));
    assert.deepEqual(resources.sort(), [
      "dotnet",
      "kestrel",
      "kestrel-stage.bs",
      "object-open.bs",
      "object-patch.bs",
      "runtime-bootstrap.bs",
    ]);
    for (const path of entries.filter((p) => p.startsWith("package/build/") && p.endsWith(".js"))) {
      const code = await readFile(join(temporary, path), "utf8");
      assert.doesNotMatch(code, /unsafe_eval_|application\/vnd\.boristype\.call/);
      if (path !== "package/build/installer-soap.js")
        assert.doesNotMatch(code, /\/api\/spxml\/CallMethod|\/spxml_web\/main\.htm|application\/soap\+xml/);
      if (path !== "package/build/hcm/runtime/kestrel.js") assert.doesNotMatch(code, /\.callMethod\(/);
    }
    const bundle = join(extracted, "resources/dotnet");
    const manifest = JSON.parse(await readFile(join(bundle, "manifest.json"), "utf8"));
    const packageManifest = JSON.parse(await readFile(join(extracted, "package.json"), "utf8"));
    const target = { name: packageManifest.name, version: packageManifest.version };
    await inspectArchive(archive, target);
    const altered = structuredClone(manifest);
    altered.bootstrap.buildId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    await writeFile(join(bundle, "manifest.json"), JSON.stringify(altered));
    execFileSync("tar", ["-czf", archive, "package"], { cwd: temporary });
    await assert.rejects(inspectArchive(archive, target, { verifyManagedIdentity: true }), /runtime assembly identity mismatch/i);
    await writeFile(join(bundle, "manifest.json"), JSON.stringify(manifest));
    execFileSync("tar", ["-czf", archive, "package"], { cwd: temporary });
    await inspectArchive(archive, target, { verifyManagedIdentity: true });
    assert.ok(
      !entries.some((path) =>
        /BorisType\.FileSystem|dotnet\/component\/|\/(?:runtime-operation|file-operation|search-files)\.bs$/.test(path),
      ),
    );
    for (const file of ["cache.bs", "resource-inspect.bs"]) {
      assert.ok(!entries.includes("package/resources/" + file), file + " must only ship inside the Kestrel release");
    }
    const library = await readFile(join(extracted, "resources/kestrel/release/spxml/objects.bs"), "utf8");
    // The CLI composes a standalone startup loader from these two helpers.
    for (const file of ["object-open.bs", "object-patch.bs"]) {
      const source = await readFile(join(extracted, "resources", file), "utf8");
      assert.ok(source.trim() && library.includes(source.replaceAll("\r\n", "\n")));
    }
    assert.match(library, /function BtCache\(/);
    assert.match(library, /function BtInspectResource\(/);
    const descriptor = manifest.bootstrap;
    assert.deepEqual((await readdir(join(bundle, "bootstrap"))).sort(), descriptor.files.map((file) => file.path).sort());
    for (const file of descriptor.files) {
      assert.match(file.path, /\.(?:dll|deps\.json)$/);
      const bytes = await readFile(join(bundle, "bootstrap", file.path));
      assert.equal(bytes.length, file.bytes);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
    }
    const sdk = await import(pathToFileURL(join(extracted, "build/index.js")));
    const kestrel = JSON.parse(await readFile(join(extracted, "resources/kestrel/manifest.json"), "utf8"));
    assert.match(kestrel.transportId, /^[0-9a-f]{64}$/);
    assert.deepEqual(await sdk.getBundledKestrelIdentity(), { transportId: kestrel.transportId, buildId: kestrel.buildId });
    assert.ok(entries.includes(`package/resources/kestrel/release/BorisType.CliTransport.${kestrel.transportId}.dll`));
    assert.deepEqual(entries.filter((name) => /^package\/resources\/[^/]+\.bs$/.test(name)).sort(), [
      "package/resources/kestrel-stage.bs",
      "package/resources/object-open.bs",
      "package/resources/object-patch.bs",
      "package/resources/runtime-bootstrap.bs",
    ]);
    assert.equal(sdk.InstallerSoap, undefined);
    const carrier = {
      rows: [{ entries: [['"id"', { integer: "7349577710243911718" }]] }],
      returnedRows: 1,
      truncated: false,
      limitReason: null,
    };
    const api = new sdk.WshcmApi({ directPlatformCall: async () => JSON.stringify(carrier) });
    assert.deepEqual(await api.xquery({ query: "sql: SELECT id" }), {
      rows: [{ id: 7349577710243911718n }],
      returnedRows: 1,
      truncated: false,
      limitReason: null,
    });
    const deps = descriptor.files.find((file) => file.path.endsWith(".deps.json"));
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(bundle, "bootstrap", deps.path), " ");
    execFileSync("tar", ["-czf", archive, "package"], { cwd: temporary });
    await assert.rejects(inspectArchive(archive, target), /runtime artifact hash mismatch/i);
    const { loadBundle } = await import(pathToFileURL(join(extracted, "build/hcm/runtime/bundle.js")));
    await assert.rejects(loadBundle(bundle), (error) => error.reason === "ArtifactMismatch");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
