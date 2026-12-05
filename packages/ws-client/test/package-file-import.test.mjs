import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { packagePlatform } from "./helpers/package-platform.mjs";
import { objectPackage } from "./helpers/package-fixtures.mjs";

const library = await readFile(new URL("../resources/package-operation.bs", import.meta.url), "utf8");

function fixture() {
  const id = randomUUID();
  const url = "x-local://trash/boristype_packages/" + id + "/archive.zip";
  const bytes = objectPackage();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const calls = [];
  const p = packagePlatform({
    FileSize: (path) => p.files.get(path).length,
    DeleteDirectory() {},
    CodeLiteral: JSON.stringify,
    XQuery: () => [],
    UrlFromDocID: String,
    OpenDoc: () => ({ TopElem: { basic: {}, Name: "cost_center" } }),
    tools: {
      get_version: () => "2025.2",
      get_package_log(path) {
        calls.push(["form", path]);
        return {
          error: 0,
          temp_package_url: "/temp",
          download_packages: [
            {
              id: "pkg-one",
              url: "objects.zip",
              type: "objects",
              temp_package_url: "/part",
              objects: [{ id: "9007199254740993", type: "cost_center" }],
            },
          ],
        };
      },
      uni_process_package(path, form) {
        calls.push(["import", path]);
        assert.deepEqual(Buffer.from(p.files.get(path)), bytes);
        assert.equal(form.download_packages[0].objects[0].selected, true);
        return { error: 0, error_text: "", progress_count: 1 };
      },
    },
  });
  const call = (input) => p.evaluator.eval(library + "\nreturn BtPackageOperation(" + JSON.stringify(input) + ");");
  async function upload() {
    assert.equal((await call({ operation: "upload", operationId: id })).ok, true);
    p.files.set(url, bytes);
  }
  const seal = (hash = sha256) => call({ operation: "seal_upload", operationId: id, sizeBytes: bytes.length, sha256: hash });
  const apply = () =>
    call({
      operation: "import",
      operationId: randomUUID(),
      sourceId: id,
      sha256,
      manifest: [{ id: "pkg-one", type: "objects", objectCount: 1, objectTypes: { "9007199254740993": "cost_center" } }],
      selectedPackages: { "pkg-one": true },
      selectedObjects: { "9007199254740993": true },
    });
  return { upload, seal, apply, url, calls };
}

test("a sealed SOAP upload goes straight to the native importer using the original ZIP", async () => {
  const f = fixture();
  await f.upload();
  assert.equal((await f.seal()).ok, true);
  const result = await f.apply();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.body.status, "completed");
  assert.deepEqual(f.calls, [
    ["form", f.url],
    ["import", f.url],
  ]);
});

test("SOAP checks the uploaded ZIP digest before accepting it for import", async () => {
  const f = fixture();
  await f.upload();
  const failed = await f.seal("0".repeat(64));
  assert.equal(failed.code, "Conflict");
  assert.equal((await f.apply()).ok, false);
  assert.deepEqual(f.calls, []);
});
