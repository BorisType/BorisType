import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, mkdir, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { verifyBootstrap } from "../build/hcm/runtime/runtime.js";
import { runtimeTransport } from "./helpers/runtime-transport.mjs";

async function bundle(t) {
  const directory = await mkdtemp(join(tmpdir(), "boristype-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const descriptor = (id, bytes, buildId) => ({
    id,
    version: "0.1.0-alpha.4",
    apiVersion: 1,
    targetFramework: "net9.0",
    buildId,
    entryAssembly: `${id}.dll`,
    files: [{ path: `${id}.dll`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }],
  });
  const bootstrapBytes = Buffer.from("bootstrap fixture bytes");
  const manifest = {
    schemaVersion: 2,
    bootstrap: descriptor(`BorisType.RuntimeBootstrap.B${"a".repeat(64)}`, bootstrapBytes, "11111111-1111-4111-8111-111111111111"),
  };
  const bootstrapDeps = Buffer.from('{"runtimeTarget":{"name":".NETCoreApp,Version=v9.0"}}');
  manifest.bootstrap.files.push({
    path: `${manifest.bootstrap.id}.deps.json`,
    bytes: bootstrapDeps.length,
    sha256: createHash("sha256").update(bootstrapDeps).digest("hex"),
  });
  await mkdir(join(directory, "bootstrap"));
  await writeFile(join(directory, "bootstrap", manifest.bootstrap.entryAssembly), bootstrapBytes);
  await writeFile(join(directory, "bootstrap", `${manifest.bootstrap.id}.deps.json`), bootstrapDeps);
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
  return { directory, manifest, bootstrapBytes };
}

test("Kestrel bootstrap verifies both files, including an already installed helper", async (t) => {
  const { directory, manifest, bootstrapBytes } = await bundle(t);
  const transport = runtimeTransport();
  assert.equal(await verifyBootstrap(transport, directory), manifest.bootstrap.id);
  assert.equal(transport.files.size, 2);
  assert.deepEqual([...transport.files.values()][0], bootstrapBytes);
  assert.equal(await verifyBootstrap(transport, directory), manifest.bootstrap.id);
  assert.deepEqual(transport.calls, ["bootstrap", "bootstrap"]);
});

for (const change of ["missing manifest", "legacy bundle", "invalid path", "duplicate file", "missing file", "wrong hash"]) {
  test(`Kestrel bootstrap blocks ${change} before contacting HCM`, async (t) => {
    const { directory, manifest, bootstrapBytes } = await bundle(t);
    const helper = join(directory, "bootstrap", manifest.bootstrap.entryAssembly);
    const metadata = join(directory, "manifest.json");
    if (change === "missing manifest") await rm(metadata);
    else if (change === "missing file") await rm(helper);
    else if (change === "wrong hash") await writeFile(helper, Buffer.alloc(bootstrapBytes.length));
    else {
      if (change === "legacy bundle") manifest.component = manifest.bootstrap;
      if (change === "invalid path") manifest.bootstrap.files[0].path = "../other.dll";
      if (change === "duplicate file") manifest.bootstrap.files[1] = manifest.bootstrap.files[0];
      await writeFile(metadata, JSON.stringify(manifest));
    }
    const transport = runtimeTransport();
    await assert.rejects(
      verifyBootstrap(transport, directory),
      (e) => e.reason === (["wrong hash", "missing file"].includes(change) ? "ArtifactMismatch" : "InvalidBundle"),
    );
    assert.deepEqual(transport.calls, []);
  });
}

for (const failure of ["corruptReadback", "lostResponse", "uploadError"]) {
  test(`helper ${failure} never loads an unverified assembly or retries automatically`, async (t) => {
    const fixture = await bundle(t);
    const transport = runtimeTransport({
      uploadError: failure === "uploadError",
      afterBootstrap: (wire) => {
        if (failure === "lostResponse") throw new Error("Lost bootstrap response");
        if (failure === "corruptReadback") {
          const data = JSON.parse(JSON.parse(wire));
          data.files[fixture.manifest.bootstrap.entryAssembly] = Buffer.from("corrupt").toString("base64");
          return JSON.stringify(JSON.stringify(data));
        }
        return wire;
      },
    });
    await assert.rejects(verifyBootstrap(transport, fixture.directory), /Kestrel bootstrap/);
    assert.deepEqual(transport.calls, ["bootstrap"]);
  });
}

test("a corrupt existing immutable helper is rejected without overwriting it", async (t) => {
  const fixture = await bundle(t);
  const transport = runtimeTransport();
  const helperPath = `/WebsoftServer/dotnetcore/shared/.boristype-runtime/bootstrap/${fixture.manifest.bootstrap.id}/${fixture.manifest.bootstrap.entryAssembly}`;
  const corrupt = Buffer.from("corrupt installed helper");
  transport.files.set(helperPath, corrupt);
  await assert.rejects(verifyBootstrap(transport, fixture.directory), /readback/);
  assert.deepEqual(transport.files.get(helperPath), corrupt);
  assert.deepEqual(transport.calls, ["bootstrap"]);
});

test("bootstrap declares loop temporaries once for multi-file BorisScript bundles", async () => {
  const template = await readFile(new URL("../resources/runtime-bootstrap.bs", import.meta.url), "utf8");
  const loopBody = template.slice(template.indexOf("{", template.indexOf("for (")) + 1);
  assert.doesNotMatch(loopBody, /\bvar\s+/);
});
