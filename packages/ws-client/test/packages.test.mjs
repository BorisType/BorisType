import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "../build/index.js";

test("package SDK exports strict schemas and API", () => {
  assert.equal(typeof sdk.WshcmPackages, "function");
  assert.equal(typeof sdk.WshcmPackageError, "function");
  assert.ok(new sdk.WshcmApi({ directPlatformCall: async () => {} }).packages instanceof sdk.WshcmPackages);
});
test("package schemas preserve exact IDs, defaults, XOR and revision requirements", () => {
  const s = sdk.packageSchemas;
  assert.ok(s);
  assert.equal(s.exportPackage.parse({ objectIds: ["18446744073709551615"] }).includeRelatedObjects, false);
  for (const input of [
    { customTemplates: ["request_type"] },
    { objectIds: [], customTemplates: ["request_type"] },
    { objectIds: ["1"], customTemplates: ["request_type"] },
  ])
    assert.equal(s.exportPackage.safeParse(input).success, true);
  for (const input of [
    {},
    { objectIds: ["1"], schemaId: "a", revision: "a".repeat(64) },
    { objectIds: [1] },
    ...["not-an-id", "", "0", "01", "-1", "1.5", " 1", "1e3"].map((id) => ({ objectIds: [id] })),
    { objectIds: [] },
    { customTemplates: [] },
    { customTemplates: ["request_type:123"] },
    { customTemplates: ["request_type"], schemaId: "a", revision: "a".repeat(64) },
    { objectIds: Array(10001).fill("1") },
    { objectIds: ["18446744073709551616"] },
    { schemaId: "a" },
    { objectIds: ["1"], unknown: true },
  ])
    assert.equal(s.exportPackage.safeParse(input).success, false);
  assert.equal(s.listSchemas.parse({}).limit, 100);
  assert.equal(s.getSchema.safeParse({ schemaId: "a", limit: 1001 }).success, false);
  assert.equal(s.saveSchema.safeParse({ name: "new" }).success, true);
  assert.equal(s.saveSchema.safeParse({ name: "new", schemaId: "a" }).success, false);
  assert.equal(s.inspectPackage.safeParse({ localPath: "/tmp/a", artifactId: crypto.randomUUID() }).success, false);
  assert.equal(s.importPackage.parse({ inspectionId: crypto.randomUUID() }).includeFiles, false);
});

import { packagePlatform as platform, packageExportPlatform as exportingPlatform } from "./helpers/package-platform.mjs";
test("Kestrel manages package schemas and receipts through the packages route", async () => {
  const library = await readFile(new URL("../resources/package-operation.bs", import.meta.url), "utf8");
  const p = platform({ LdsCurUserID: 42n });
  const service = new sdk.WshcmPackages({
    eval: () => assert.fail("Unexpected evaluator fallback"),
    directPlatformCall: (route, input) => {
      assert.equal(route, "packages");
      return p.evaluator.eval(library + "\nreturn BtDirectPackage(" + JSON.stringify(JSON.stringify(input)) + ", false);");
    },
  });
  const {
    items: [neighbor],
  } = await service.listSchemas();
  const created = await service.saveSchema({ name: "own" });
  assert.equal((await service.getOperation({ operationId: created.operation.operationId })).accountId, "42");
  const schemaId = created.schemaId;
  const id = "18446744073709551615";
  const added = await service.addObjects({ schemaId, revision: created.revision, objectIds: [id] });
  const { objects } = await service.getSchema({ schemaId });
  assert.deepEqual(
    objects.map((object) => object.id),
    [id],
  );
  await assert.rejects(service.deleteSchema({ schemaId, revision: neighbor.revision }), /Conflict/);
  const removed = await service.removeObjects({ schemaId, revision: added.revision, objectIds: [id] });
  const renamed = await service.saveSchema({ schemaId, revision: removed.revision, name: "renamed" });
  await service.deleteSchema({ schemaId, revision: renamed.revision });
  assert.deepEqual(
    (await service.listSchemas()).items.map((item) => item.schemaId),
    [neighbor.schemaId],
  );
});

test("native resource retains neighbors, exact IDs and rejects stale common revision", async () => {
  assert.ok(sdk.WshcmPackages);
  const p = platform();
  const service = new sdk.WshcmPackages(p.evaluator);
  const before = await service.listSchemas();
  const created = await service.saveSchema({ name: "own" });
  assert.equal(p.saved[0].name, "neighbor");
  assert.equal(p.saves, 1);
  const added = await service.addObjects({ schemaId: created.schemaId, revision: created.revision, objectIds: ["18446744073709551615"] });
  const read = await service.getSchema({ schemaId: created.schemaId });
  assert.equal(read.objects[0].id, "18446744073709551615");
  await assert.rejects(service.deleteSchema({ schemaId: created.schemaId, revision: before.items[0].revision }), /Conflict/);
  p.mutate();
  await assert.rejects(
    service.removeObjects({ schemaId: created.schemaId, revision: added.revision, objectIds: ["18446744073709551615"] }),
    /Conflict/,
  );
  assert.equal(p.saves, 2);
});

test("an unchecked named export records a failed receipt even if the schema snapshot is current again", async () => {
  const library = await readFile(new URL("../resources/package-operation.bs", import.meta.url), "utf8");
  let exports = 0;
  const p = platform({
    LdsCurUserID: 42n,
    tools: {
      create_list_package: () => {
        exports++;
        throw Error("Unexpected export");
      },
    },
  });
  async function call(request) {
    const result = await p.evaluator.eval(library + "\nreturn BtDirectPackage(" + JSON.stringify(JSON.stringify(request)) + ", false);");
    return JSON.parse(result);
  }
  const schemaId = "baseline";
  const {
    body: { snapshot },
  } = await call({ operation: "get", operationId: randomUUID(), schemaId, offset: 0, limit: 1 });
  const operationId = randomUUID();
  const error = await call({ operation: "export", operationId, schemaId, expected: snapshot });
  assert.equal(exports, 0);
  assert.equal(error.code, "Conflict");
  assert.equal(error.status, "not_attempted");
  const { body: receipt } = await call({ operation: "status", operationId });
  assert.equal(receipt.accountId, "42");
  assert.equal(receipt.operationId, operationId);
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.phase, error.phase);
  assert.equal(receipt.error, error.message);
});
test("lost native acknowledgement exposes durable receipt identity and never repeats mutation", async () => {
  assert.ok(sdk.WshcmPackages);
  const p = platform();
  let lose = false;
  const service = new sdk.WshcmPackages({
    directPlatformCall: async (route, input) => {
      const r = await p.evaluator.directPlatformCall(route, input);
      if (lose) {
        lose = false;
        throw Error("lost ack");
      }
      return r;
    },
  });
  lose = true;
  let failure;
  try {
    await service.saveSchema({ name: "own" });
  } catch (e) {
    failure = e;
  }
  assert.equal(failure.details.status, "unknown");
  assert.equal(p.saves, 1);
  assert.ok(failure.details.operationId);
  const receipt = await service.getOperation({ operationId: failure.details.operationId });
  assert.equal(receipt.status, "completed");
  assert.equal(p.saves, 1);
});

test("direct package preflight distinguishes a new mutation from a historical receipt", async () => {
  const operationId = randomUUID();
  const service = new sdk.WshcmPackages({
    directPlatformCall: () => {
      throw new sdk.WshcmDispatchError("Transport unavailable", false);
    },
    eval: () => assert.fail("Unexpected evaluator fallback"),
  });
  await assert.rejects(
    service.saveSchema({ name: "new", operationId }),
    (error) => error.details.operationId === operationId && error.details.status === "not_attempted",
  );
  await assert.rejects(
    service.getOperation({ operationId }),
    (error) => error.details.operationId === operationId && error.details.status === "unknown",
  );
});
import { mkdtemp, writeFile, readFile, rm, mkdir, chmod, readdir, link, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
test("WshcmApi honors its package artifact directory and preserves the default", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bt-api-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const evaluator = { eval: () => assert.fail("Local store lookup must not need HCM") };
  const artifactId = randomUUID();
  const defaultDirectory = join(homedir(), ".boristype", "package-artifacts");
  const configuredDirectory = join(root, "custom artifacts");
  const defaultApi = new sdk.WshcmApi(evaluator);
  const configuredApi = new sdk.WshcmApi(
    evaluator,
    { installationName: "existing-runtime-option" },
    {
      artifactDirectory: configuredDirectory,
    },
  );
  await assert.rejects(defaultApi.packages.artifacts.get(artifactId), {
    code: "ENOENT",
    path: join(defaultDirectory, artifactId + ".json"),
  });
  await assert.rejects(configuredApi.packages.artifacts.get(artifactId), {
    code: "ENOENT",
    path: join(configuredDirectory, artifactId + ".json"),
  });
  assert.throws(() => new sdk.WshcmApi(evaluator, { artifactDirectory: "relative/path" }), /must be absolute/);
  assert.throws(() => new sdk.WshcmApi(evaluator, {}, { artifactDirectory: "relative/path" }), /must be absolute/);
});

test("inspect admits local ZIPs only from its import directory before capture or native dispatch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bt-import-root-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const importDirectory = join(root, "inbox");
  const artifactDirectory = join(root, "artifacts");
  const elsewhere = join(root, "inbox-other");
  await Promise.all([mkdir(importDirectory), mkdir(artifactDirectory), mkdir(elsewhere)]);
  const outside = join(elsewhere, "valid.zip");
  await writeFile(outside, objectPackage());
  const p = platform();
  const service = new sdk.WshcmPackages(p.evaluator, { projectDirectory: importDirectory, artifactDirectory });
  const denied = (error) => error.details?.code === "ImportPathDenied" && error.details.status === "not_attempted";
  await assert.rejects(service.inspectPackage({ localPath: outside }), denied);
  const defaults = new sdk.WshcmPackages(p.evaluator, { artifactDirectory });
  await assert.rejects(defaults.inspectPackage({ localPath: outside }), denied);
  if (process.platform !== "win32") {
    await link(outside, join(importDirectory, "hardlink.zip"));
    await assert.rejects(service.inspectPackage({ localPath: join(importDirectory, "hardlink.zip") }), denied);
    await symlink(join(importDirectory, "missing"), join(importDirectory, "dangling.zip"));
    await assert.rejects(service.inspectPackage({ localPath: join(importDirectory, "dangling.zip") }), denied);
    await symlink(elsewhere, join(importDirectory, "link"));
    await assert.rejects(service.inspectPackage({ localPath: join(importDirectory, "link", "valid.zip") }), denied);
  }
  assert.deepEqual(await readdir(artifactDirectory), []);
  assert.equal(p.files.size, 0);
});

test("rejecting an invalid inbox archive removes its snapshot and preserves the source", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bt-invalid-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const importDirectory = join(root, "inbox");
  const artifactDirectory = join(root, "artifacts");
  await Promise.all([mkdir(join(importDirectory, "release"), { recursive: true }), mkdir(artifactDirectory)]);
  const source = join(importDirectory, "release", "invalid.zip");
  await writeFile(source, "invalid package");
  const p = platform();
  const service = new sdk.WshcmPackages(p.evaluator, { projectDirectory: importDirectory, artifactDirectory });
  await assert.rejects(service.inspectPackage({ localPath: source }), (error) => error.details?.code === "InvalidPackage");
  assert.deepEqual(await readdir(artifactDirectory), []);
  assert.equal(await readFile(source, "utf8"), "invalid package");
  assert.equal(p.files.size, 0);
});

test("product transfer preserves binary across exclusive 256 KiB boundaries and seals uploads", async () => {
  const { uploadPackage, downloadPackage } = await import("../build/hcm/packages/transfer.js");
  const dir = await mkdtemp(join(tmpdir(), "bt-transfer-"));
  const data = Buffer.alloc(2 * 262144 + 19);
  for (let i = 0; i < data.length; i++) data[i] = i % 256;
  let p;
  const ranges = [];
  p = platform({
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (b) => Buffer.from(b).toString("base64"),
    Base64Decode: (b) => Buffer.from(b, "base64"),
    LoadFileDataRange: (path, a, b) => {
      ranges.push([a, b]);
      return Buffer.from(p.files.get(path)).subarray(a, b);
    },
    PutFileDataRange: (path, a, b, value) => {
      assert.equal(value.length, b - a);
      p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), value]));
    },
  });
  try {
    const path = join(dir, "input.zip");
    await writeFile(path, data);
    const id = randomUUID();
    const artifact = { localPath: path, sizeBytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    await uploadPackage(p.evaluator, id, artifact);
    assert.deepEqual(ranges, []);
    const downloaded = await downloadPackage(p.evaluator, id, data.length, dir);
    assert.deepEqual(await readFile(downloaded), data);
    assert.ok(ranges.every(([a, b]) => b - a <= 262144));
    const status = await new sdk.WshcmPackages(p.evaluator).getOperation({ operationId: id });
    assert.equal(status.phase, "uploaded");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
import { objectPackage, zip } from "./helpers/package-fixtures.mjs";
test("Kestrel imports fresh or inspected project ZIPs without reading back archive bytes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bt-package-file-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = "release.zip";
  const bytes = objectPackage();
  const requests = [];
  const operationId = randomUUID();
  const service = new sdk.WshcmPackages(
    {
      directPlatformCall: async (route, request) => {
        assert.equal(route, "packages");
        requests.push(request);
        const receipt = {
          operationId: request.operationId,
          accountId: "1",
          targetId: "target-test-fixture",
          operation: request.operation === "seal_upload" ? "upload" : request.operation,
          phase: request.operation === "seal_upload" ? "uploaded" : "finished",
          status: "completed",
          verification: "platform_report_only",
          error: "",
          reportIds: [],
          downloadIds: [],
        };
        let body = receipt;
        if (request.operation === "write_chunk") body = { sizeBytes: request.end };
        if (request.operation === "read_chunk") body = { data: bytes.subarray(request.start, request.end).toString("base64") };
        if (request.operation === "preview")
          body = {
            operation: receipt,
            serverVersion: "fixture",
            parts: [
              {
                id: "pkg-one",
                type: "objects",
                versionMismatch: false,
                alreadyImported: false,
                objects: [{ id: "9007199254740993", conflict: false }],
              },
            ],
          };
        return JSON.stringify({ ok: true, body });
      },
    },
    { projectDirectory: dir, artifactDirectory: join(dir, "artifacts") },
  );
  await writeFile(join(dir, inputPath), "invalid");
  await assert.rejects(
    () => service.importPackageFile({ inputPath }),
    (err) => err.details?.code === "InvalidPackage",
  );
  await writeFile(join(dir, inputPath), bytes);
  await assert.rejects(
    () => service.importPackageFile({ inputPath, objectIds: ["1"] }),
    (err) => err.details?.code === "InvalidSelection",
  );
  assert.deepEqual(requests, []);
  const result = await service.importPackageFile({
    inputPath,
    operationId: operationId.toUpperCase(),
    packageIds: ["pkg-one"],
    allowReimport: true,
  });
  assert.equal(result.operationId, operationId);
  assert.equal(result.status, "completed");
  assert.deepEqual(
    requests.map((r) => r.operation),
    ["upload", "write_chunk", "seal_upload", "import"],
  );
  assert.deepEqual(Buffer.from(requests[1].data, "base64"), bytes);
  const imported = requests.at(-1);
  assert.equal(imported.sourceId, requests[0].operationId);
  assert.notEqual(imported.sourceId, imported.operationId);
  assert.equal(imported.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual(imported.selectedObjects, { "9007199254740993": true });
  assert.deepEqual(imported.selectedPackages, { "pkg-one": true });
  assert.equal(imported.allowReimport, true);
  assert.equal(imported.includeFiles, false);
  assert.deepEqual(await readdir(dir), [inputPath]);

  requests.length = 0;
  const { inspectionId } = await service.inspectPackage({ inputPath });
  await service.importPackage({ inspectionId });
  assert.deepEqual(
    requests.map((request) => request.operation),
    ["upload", "write_chunk", "seal_upload", "preview", "import"],
  );
  assert.equal(requests.at(-1).sourceId, inspectionId);
  assert.equal(requests.at(-1).sha256, imported.sha256);
});

test("immutable inspection rejects outside selection, repeat/version/type conflicts and returns reports", async () => {
  assert.equal(typeof sdk.WshcmPackages.prototype.inspectPackage, "function");
  const dir = await mkdtemp(join(tmpdir(), "bt-preview-"));
  let applied = 0;
  let existsType = "cost_center";
  let reimport = false;
  let version = "2025.2.1333";
  let outcome = { error: 0, error_text: "", progress_count: 1, list_count: 1 };
  let p;
  const fakeForm = () => ({
    error: 0,
    error_text: "",
    temp_package_url: "file:///tmp/owned-preview",
    GetXml: () => "<view_package/>",
    download_packages: [
      {
        id: "pkg-one",
        type: "objects",
        url: "objects.zip",
        base_url: "",
        temp_package_url: "file:///tmp/owned-part",
        objects: [{ id: "9007199254740993", type: "cost_center", name: "fixture", selected: true }],
        deleted_objects: [],
      },
    ],
  });
  const tools = {
    get_cur_user_id: () => 1n,
    random_string: () => "target-identity-123456789",
    get_package_log: () => fakeForm(),
    get_version: () => version,
    uni_process_package: (_url, form) => {
      applied++;
      assert.equal(form.download_packages[0].selected_custom_templates, false);
      return outcome;
    },
  };
  const reportStatuses = [];
  p = platform({
    tools,
    PutFileData(path, value) {
      if (path.endsWith("/receipt.json.tmp")) {
        const receipt = JSON.parse(value);
        if (receipt.phase === "reports") reportStatuses.push(receipt.status);
      }
      p.files.set(path, value);
    },
    CodeLiteral: JSON.stringify,
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (b) => Buffer.from(b).toString("base64"),
    Base64Decode: (b) => Buffer.from(b, "base64"),
    LoadFileDataRange: (path, a, b) => Buffer.from(p.files.get(path)).subarray(a, b),
    PutFileDataRange: (path, a, b, value) => p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), value])),
    DeleteDirectory: () => {},
    UrlFromDocID: String,
    OpenDoc: (url) =>
      url === "9007199254740993"
        ? { TopElem: { Name: existsType } }
        : { TopElem: { basic: { server_version: "2025.2.1333" }, local_file_url: "x-local://wt_data/updates/owned.zip" } },
    XQuery: (q) =>
      q.includes("action_reports") ? [{ id: "99" }] : q.includes("download_packages") && (reimport || applied > 0) ? [{ id: "42" }] : [],
  });
  try {
    const nested = join(dir, "release");
    await mkdir(nested);
    const path = join(nested, "source.zip");
    await writeFile(path, objectPackage());
    const service = new sdk.WshcmPackages(p.evaluator, { artifactDirectory: join(dir, "artifacts"), projectDirectory: dir });
    const preview = await service.inspectPackage({ localPath: path, limit: 1 });
    await writeFile(path, "changed source");
    p.evaluator.directObjectRead = async (op, req) => {
      assert.equal(op, "package_target");
      return JSON.stringify({
        id: req.id,
        status: "existing",
        schemaXml: '<cost_center><name TYPE="string"/><id TYPE="integer"/></cost_center>',
        xml: "<cost_center><id>9007199254740993</id><name>fixture</name></cost_center>",
      });
    };
    const diff = await service.inspectPackage({ inspectionId: preview.inspectionId, compare: true, offset: 1 });
    assert.equal(diff.items[0].comparison.status, "same");
    assert.equal(applied, 0);
    delete p.evaluator.directObjectRead;
    assert.equal(preview.total, 2);
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId, objectIds: ["1"] }), /Selection/);
    assert.equal(applied, 0);
    existsType = "collaborator";
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId }), /Conflict/);
    assert.equal(applied, 0);
    existsType = "cost_center";
    version = "other";
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId }), /Version/);
    assert.equal(applied, 0);
    version = "2025.2.1333";
    reimport = true;
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId }), /Reimport/);
    assert.equal(applied, 0);
    reimport = false;
    preview.artifact.sha256 = "0".repeat(64); // Returned metadata cannot mutate the inspection binding.
    const imported = await service.importPackage({ inspectionId: preview.inspectionId.toUpperCase() });
    assert.equal(imported.status, "completed");
    assert.equal(imported.verification, "platform_report_only");
    assert.equal(applied, 1);
    assert.deepEqual(imported.reportIds, ["99"]);
    assert.deepEqual(imported.downloadIds, ["42"]);
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId }), /Reimport/);
    assert.equal(applied, 1);
    outcome = { error: 1, error_text: "one package failed", progress_count: 0, list_count: 1 };
    const partial = await service.importPackage({ inspectionId: preview.inspectionId, allowReimport: true });
    assert.equal(partial.status, "partial");
    assert.equal(partial.error, "one package failed");
    assert.deepEqual(reportStatuses, ["running", "running", "running", "running"]);
    await writeFile(preview.artifact.localPath, "tampered immutable artifact");
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId, allowReimport: true }), /integrity/);
    assert.equal(applied, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("import can reuse an inspection after preflight failure but guards a dispatched unknown outcome", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bt-import-dispatch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const localPath = join(directory, "source.zip");
  const bytes = objectPackage();
  await writeFile(localPath, bytes);

  let applied = 0;
  const reads = [];
  const p = platform({
    CodeLiteral: JSON.stringify,
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (data) => Buffer.from(data).toString("base64"),
    Base64Decode: (data) => Buffer.from(data, "base64"),
    LoadFileDataRange: (path, start, end) => {
      const chunk = Buffer.from(p.files.get(path)).subarray(start, end);
      reads.push(chunk);
      return chunk;
    },
    PutFileDataRange: (path, _start, _end, chunk) => p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), chunk])),
    DeleteDirectory: () => {},
    OpenDoc: () => ({ TopElem: { basic: { server_version: "2025.2.1333" } } }),
    XQuery: () => [],
    tools: {
      get_version: () => "2025.2.1333",
      get_package_log: () => ({
        error: 0,
        temp_package_url: "file:///tmp/owned-preview",
        GetXml: () => "<view_package/>",
        download_packages: [
          {
            id: "pkg-one",
            type: "objects",
            url: "objects.zip",
            temp_package_url: "file:///tmp/owned-part",
            objects: [{ id: "9007199254740993", type: "cost_center", selected: true }],
          },
        ],
      }),
      uni_process_package: () => {
        applied++;
        return { error: 0, error_text: "", progress_count: 1 };
      },
    },
  });
  const unavailable = new sdk.WshcmDispatchError("Probe failed before dispatch", false);
  const lostAck = new sdk.WshcmDispatchError("Import response was lost", true);
  let preflightDown = false;
  let loseImportResponse = false;
  let substituteReceipt;
  const service = new sdk.WshcmPackages(
    {
      directPlatformCall: async (route, input) => {
        if (preflightDown && ["import", "status"].includes(input.operation)) throw unavailable;
        const response = await p.evaluator.directPlatformCall(route, input);
        if (loseImportResponse && input.operation === "import") throw lostAck;
        if (substituteReceipt && input.operation === substituteReceipt.step) {
          const envelope = JSON.parse(response);
          Object.assign(envelope.body, substituteReceipt.fields);
          return JSON.stringify(envelope);
        }
        return response;
      },
    },
    { artifactDirectory: join(directory, "artifacts"), projectDirectory: directory },
  );
  const { inspectionId } = await service.inspectPackage({ localPath });
  reads.length = 0;
  const operationId = randomUUID();
  preflightDown = true;
  await assert.rejects(service.importPackage({ inspectionId, operationId }), (error) => {
    assert.ok(error instanceof sdk.WshcmPackageError);
    assert.equal(error.details.operationId, operationId);
    assert.equal(error.details.status, "not_attempted");
    assert.equal(error.cause, unavailable);
    return true;
  });
  assert.deepEqual(reads, []);
  assert.equal(applied, 0);
  await assert.rejects(service.getOperation({ operationId }), (error) => {
    assert.equal(error.details.operationId, operationId);
    assert.equal(error.details.status, "unknown");
    assert.equal(error.cause, unavailable);
    return true;
  });
  preflightDown = false;
  assert.equal((await service.importPackage({ inspectionId, operationId })).status, "completed");
  assert.equal(applied, 1);

  const next = await service.inspectPackage({ localPath });
  const unknownId = randomUUID();
  loseImportResponse = true;
  await assert.rejects(service.importPackage({ inspectionId: next.inspectionId, operationId: unknownId }), (error) => {
    assert.equal(error.details.operationId, unknownId);
    assert.equal(error.details.status, "unknown");
    assert.equal(error.cause, lostAck);
    return true;
  });
  assert.equal(applied, 2);
  await assert.rejects(service.importPackage({ inspectionId: next.inspectionId }), /Reimport/);
  assert.equal(applied, 2);
  assert.equal((await service.getOperation({ operationId: unknownId })).status, "completed");
  loseImportResponse = false;
  for (const [step, fields] of [
    ["import", { operationId: randomUUID() }],
    ["import", { operation: "preview" }],
    ["status", { operationId: randomUUID() }],
  ]) {
    await t.test(step + " rejects a receipt with the wrong " + Object.keys(fields)[0], async () => {
      substituteReceipt = { step, fields };
      const preview = await service.inspectPackage({ localPath });
      const expectedId = step === "status" ? unknownId : randomUUID();
      const lookup = { operationId: expectedId.toUpperCase() };
      const call =
        step === "status" ? service.getOperation(lookup) : service.importPackage({ inspectionId: preview.inspectionId, ...lookup });
      await assert.rejects(
        call,
        (error) => error instanceof sdk.WshcmPackageError && error.details.operationId === expectedId && error.details.status === "unknown",
      );
      if (step === "import") await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId }), /Reimport/);
      substituteReceipt = undefined;
      assert.equal((await service.getOperation(lookup)).operationId, expectedId);
    });
  }
});

test("direct export preserves common schema and retains partial artifact for missing IDs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bt-export-"));
  let p;
  p = platform({
    XQuery: () => [],
    CodeLiteral: JSON.stringify,
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (b) => Buffer.from(b).toString("base64"),
    LoadFileDataRange: (path, a, b) => Buffer.from(p.files.get(path)).subarray(a, b),
    tools: {
      create_list_package: (url, schema) => {
        assert.equal(schema.objects.length, 2);
        p.files.set(url, objectPackage());
        return { error: 0, error_text: "", counter: 1 };
      },
    },
  });
  try {
    const service = new sdk.WshcmPackages(p.evaluator, { artifactDirectory: join(dir, "artifacts"), sharedDirectory: join(dir, "export") });
    const result = await service.exportPackage({ objectIds: ["9007199254740993", "9007199254740993", "2"] });
    assert.equal(result.status, "partial");
    assert.deepEqual(result.missingIds, ["2"]);
    assert.equal(result.objects.total, 1);
    assert.equal(p.saves, 0);
    assert.equal(p.saved.length, 1);
    assert.equal((await service.getOperation({ operationId: result.operationId })).status, "partial");
    assert.equal((await readFile(result.artifact.localPath)).length, result.artifact.sizeBytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("direct and saved-schema export report requested template types absent from the ZIP", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bt-template-export-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bytes = zip([
    {
      name: "update.xml",
      data: "<data><basic><id>templates</id></basic><custom_templates><subdivision><fields><field><name>office</name></field></fields></subdivision></custom_templates></data>",
    },
  ]);
  let p;
  p = platform({
    XQuery: () => [],
    CodeLiteral: JSON.stringify,
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (data) => Buffer.from(data).toString("base64"),
    LoadFileDataRange: (path, start, end) => Buffer.from(p.files.get(path)).subarray(start, end),
    tools: {
      create_list_package: (url, schema) => {
        assert.equal(schema.objects.length, 0);
        assert.equal(schema.process_custom_templates, true);
        assert.deepEqual(
          Array.from(schema.custom_templates, (entry) => entry.catalog_name),
          ["subdivision", "empty_type"],
        );
        p.files.set(url, bytes);
        return { error: 0, error_text: "", counter: 0 };
      },
    },
  });
  const service = new sdk.WshcmPackages(p.evaluator, { artifactDirectory: directory, sharedDirectory: join(directory, "export") });
  const result = await service.exportPackage({ customTemplates: ["subdivision", "empty_type", "subdivision"] });
  assert.equal(result.objects.total, 0);
  assert.deepEqual(result.customTemplateTypes, ["subdivision"]);
  assert.deepEqual(result.missingCustomTemplates, ["empty_type"]);
  assert.equal(result.status, "partial");
  assert.equal((await service.getOperation({ operationId: result.operationId })).status, "partial");
  assert.equal(p.saves, 0);

  const schema = await service.saveSchema({
    name: "Templates",
    settings: { processCustomTemplates: true, customTemplates: ["subdivision", "empty_type"] },
  });
  const { revision } = await service.getSchema({ schemaId: schema.schemaId });
  const configured = await service.exportPackage({ schemaId: schema.schemaId, revision });
  assert.deepEqual(configured.missingCustomTemplates, ["empty_type"]);
  assert.equal(configured.status, "partial");
  assert.equal((await service.getOperation({ operationId: configured.operationId })).status, "partial");
});

test("a native finish rejection preserves the acknowledged export and its artifact", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bt-export-receipt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const p = exportingPlatform();
  const operationId = randomUUID();
  const receiptPath = `x-local://trash/boristype_packages/${operationId}/receipt.json`;
  let acknowledged;
  const service = new sdk.WshcmPackages(
    {
      directPlatformCall: async (route, input) => {
        if (input.operation === "finish_export") {
          const receipt = p.files.get(receiptPath);
          // Simulate the native finish check seeing an already finalized receipt.
          p.files.set(receiptPath, JSON.stringify({ ...JSON.parse(receipt), phase: "downloaded" }));
          try {
            return await p.evaluator.directPlatformCall(route, input);
          } finally {
            p.files.set(receiptPath, receipt);
          }
        }
        const response = await p.evaluator.directPlatformCall(route, input);
        if (input.operation === "export") acknowledged = JSON.parse(response).body.operation;
        return response;
      },
    },
    { artifactDirectory: directory, sharedDirectory: join(directory, "export") },
  );
  await assert.rejects(service.exportPackage({ objectIds: ["9007199254740993"], operationId }), (error) => {
    assert.ok(error instanceof sdk.WshcmPackageError);
    assert.equal(error.details.operationId, operationId);
    assert.equal(error.details.code, "Conflict");
    assert.equal(error.details.status, "unknown");
    assert.equal(error.details.stepStatus, "not_attempted");
    assert.equal(acknowledged.phase, "exported");
    assert.deepEqual(error.details.lastKnownOperation, acknowledged);
    assert.ok(error.cause instanceof sdk.WshcmPackageError);
    assert.equal(error.cause.details.status, "not_attempted");
    assert.match(error.cause.message, /Export already finalized/);
    return true;
  });
  const { artifact, ...receipt } = await service.getOperation({ operationId });
  assert.deepEqual(receipt, acknowledged);
  assert.deepEqual(await readFile(artifact.localPath), objectPackage());
});

test("reused operation IDs and changed account/target reject before mutation or receipt disclosure", async () => {
  let user = 1n;
  const p = platform({ tools: { get_cur_user_id: () => user } });
  const service = new sdk.WshcmPackages(p.evaluator);
  const operationId = randomUUID();
  await service.saveSchema({ name: "own", operationId });
  await assert.rejects(service.saveSchema({ name: "duplicate", operationId }), /Conflict/);
  assert.equal(p.saves, 1);
  user = 2n;
  await assert.rejects(new sdk.WshcmPackages(p.evaluator).getOperation({ operationId }), /ContextMismatch/);
  user = 1n;
  const identity = "x-local://trash/boristype_packages/identity.txt";
  const original = p.files.get(identity);
  p.files.set(identity, "another-target");
  await assert.rejects(new sdk.WshcmPackages(p.evaluator).getOperation({ operationId }), /ContextMismatch/);
  p.files.set(identity, original);
  assert.equal((await new sdk.WshcmPackages(p.evaluator).getOperation({ operationId })).status, "completed");
  assert.equal(p.saves, 1);
});
for (const wire of [null, {}, JSON.stringify({ ok: true }), JSON.stringify(JSON.stringify({ ok: true, body: {} }))])
  test("invalid native carriers retain operation identity and unknown outcome", async () => {
    let calls = 0;
    const operationId = randomUUID();
    const service = new sdk.WshcmPackages({
      directPlatformCall: async () => {
        calls++;
        return wire;
      },
    });
    await assert.rejects(
      service.saveSchema({ name: "own", operationId }),
      (error) => error.details.operationId === operationId && error.details.status === "unknown",
    );
    assert.equal(calls, 1);
  });
const validInputs = {
  listSchemas: {},
  getSchema: { schemaId: "owned" },
  saveSchema: { name: "owned" },
  deleteSchema: { schemaId: "owned", revision: "a".repeat(64) },
  addObjects: { schemaId: "owned", revision: "a".repeat(64), objectIds: ["1"] },
  removeObjects: { schemaId: "owned", revision: "a".repeat(64), objectIds: ["1"] },
  exportPackage: { objectIds: ["1"] },
  inspectPackage: { localPath: "/tmp/input.zip" },
  importPackage: { inspectionId: randomUUID() },
  getOperation: { operationId: randomUUID() },
};
for (const [method, input] of Object.entries(validInputs))
  test(`${method} rejects extra input fields before dispatch`, async () => {
    const service = new sdk.WshcmPackages({ directPlatformCall: async () => assert.fail("Invalid input dispatched") });
    await assert.rejects(async () => service[method]({ ...input, unexpected: true }));
  });
test("package carriers enforce byte budget before parsing native body", async () => {
  const operationId = randomUUID();
  const inner = "x".repeat(40 * 1024 * 1024 + 1);
  const service = new sdk.WshcmPackages({ directPlatformCall: async () => JSON.stringify(inner) });
  await assert.rejects(
    service.saveSchema({ name: "own", operationId }),
    (error) => error.details.status === "unknown" && /envelope size/.test(error.message),
  );
});
test("standalone update ZIP retains its stable package ID in native preview", async () => {
  const { zip } = await import("./helpers/package-fixtures.mjs");
  const dir = await mkdtemp(join(tmpdir(), "bt-standalone-"));
  let p;
  let descriptor;
  p = platform({
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (b) => Buffer.from(b).toString("base64"),
    Base64Decode: (b) => Buffer.from(b, "base64"),
    LoadFileDataRange: (path, a, b) => Buffer.from(p.files.get(path)).subarray(a, b),
    PutFileDataRange: (path, a, b, value) => p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), value])),
    DeleteDirectory: () => {},
    CodeLiteral: JSON.stringify,
    XQuery: () => [],
    UrlFromDocID: String,
    OpenDoc: () => ({ TopElem: { basic: { server_version: "2025.2.1333" }, Name: "cost_center" } }),
    OpenNewDoc: () => ({ TopElem: { AddChild: () => (descriptor = {}) }, Save: () => assert.equal(descriptor.id, "standalone") }),
    tools: {
      get_version: () => "2025.2.1333",
      get_package_log: () => ({
        error: 0,
        temp_package_url: "file:///tmp/owned-standalone",
        GetXml: () => "<view_package/>",
        download_packages: [
          { id: "random-native-id", type: "objects", url: "", temp_package_url: "", objects: [{ id: "1", type: "cost_center" }] },
        ],
      }),
    },
  });
  try {
    const path = join(dir, "input.zip");
    await writeFile(
      path,
      zip([
        {
          name: "update.xml",
          data: "<data><basic><id>standalone</id><server_version>2025.2.1333</server_version></basic><cost_centers><cost_center><id>1</id><name>one</name></cost_center></cost_centers></data>",
        },
      ]),
    );
    const result = await new sdk.WshcmPackages(p.evaluator, {
      artifactDirectory: join(dir, "artifacts"),
      projectDirectory: dir,
    }).inspectPackage({
      localPath: path,
    });
    assert.equal(result.items[0].packageId, "standalone");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("package input schemas serialize for MCP without transform failures", async () => {
  const { z } = await import("zod");
  for (const schema of Object.values(sdk.packageSchemas)) assert.doesNotThrow(() => z.toJSONSchema(schema));
});
test("local transfer failure after dispatch retains the queryable operation ID", async () => {
  const { uploadPackage } = await import("../build/hcm/packages/transfer.js");
  const p = platform();
  const operationId = randomUUID();
  await assert.rejects(
    uploadPackage(p.evaluator, operationId, {
      localPath: "/nonexistent/boristype-package-fixture.zip",
      sizeBytes: 1,
      sha256: "0".repeat(64),
    }),
    (error) => error instanceof sdk.WshcmPackageError && error.details.operationId === operationId && error.details.status === "unknown",
  );
  assert.equal((await new sdk.WshcmPackages(p.evaluator).getOperation({ operationId })).status, "running");
});

test("inspection pagination does not restrict default or explicit native import selection", async () => {
  const { zip } = await import("./helpers/package-fixtures.mjs");
  const dir = await mkdtemp(join(tmpdir(), "bt-full-inspection-"));
  const groups = [
    Array.from({ length: 1000 }, (_, i) => ({ id: String(9007199254740993n + BigInt(i)), type: "cost_center", name: "fixture" })),
    [{ id: "18446744073709551615", type: "cost_center", name: "last-package" }],
  ];
  const calls = [];
  let p;
  p = platform({
    FileSize: (path) => Buffer.byteLength(p.files.get(path)),
    Base64Encode: (b) => Buffer.from(b).toString("base64"),
    Base64Decode: (b) => Buffer.from(b, "base64"),
    LoadFileDataRange: (path, a, b) => Buffer.from(p.files.get(path)).subarray(a, b),
    PutFileDataRange: (path, a, b, value) => p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), value])),
    DeleteDirectory: () => {},
    CodeLiteral: JSON.stringify,
    XQuery: () => [],
    UrlFromDocID: String,
    OpenDoc: () => ({ TopElem: { Name: "cost_center", basic: { server_version: "2025.2.1333" } } }),
    tools: {
      get_version: () => "2025.2.1333",
      get_package_log: () => ({
        error: 0,
        temp_package_url: "file:///tmp/owned-pagination",
        GetXml: () => "<view_package/>",
        download_packages: groups.map((objects, i) => ({
          id: `pkg-${i}`,
          type: "objects",
          url: `part-${i}.zip`,
          temp_package_url: `file:///tmp/owned-pagination-${i}`,
          objects: objects.map((o) => ({ ...o })),
        })),
      }),
      uni_process_package: (_url, form) => {
        calls.push(
          form.download_packages.map((part) => ({
            id: part.id,
            selected: part.selected,
            selectedIds: part.objects.filter((o) => o.selected).map((o) => String(o.id)),
          })),
        );
        return { error: 0, error_text: "", progress_count: 2, list_count: 2 };
      },
    },
  });
  try {
    const path = join(dir, "input.zip");
    await writeFile(
      path,
      zip([
        {
          name: "desc.xml",
          data: `<download_packages>${groups.map((_, i) => `<download_package><id>pkg-${i}</id><type>objects</type><url>part-${i}.zip</url></download_package>`).join("")}</download_packages>`,
        },
        ...groups.map((objects, i) => ({
          name: `part-${i}.zip`,
          data: zip([
            {
              name: "update.xml",
              data: `<data><basic><id>pkg-${i}</id><server_version>2025.2.1333</server_version></basic><cost_centers>${objects.map((o) => `<cost_center><id>${o.id}</id><name>${o.name}</name></cost_center>`).join("")}</cost_centers></data>`,
            },
          ]),
        })),
      ]),
    );
    const service = new sdk.WshcmPackages(p.evaluator, { artifactDirectory: join(dir, "artifacts"), projectDirectory: dir });
    const preview = await service.inspectPackage({ localPath: path });
    assert.equal(preview.items.length, 100);
    assert.equal(preview.total, 1003);
    await service.importPackage({ inspectionId: preview.inspectionId });
    assert.deepEqual(
      calls[0],
      groups.map((objects, i) => ({ id: `pkg-${i}`, selected: true, selectedIds: objects.map((o) => o.id) })),
    );
    const beyondPage = groups[0][999].id;
    await service.importPackage({ inspectionId: preview.inspectionId, objectIds: [beyondPage], allowReimport: true });
    assert.deepEqual(calls[1][0].selectedIds, [beyondPage]);
    assert.deepEqual(calls[1][1].selectedIds, []);
    await service.importPackage({ inspectionId: preview.inspectionId, packageIds: ["pkg-1"], allowReimport: true });
    assert.equal(calls[2][0].selected, false);
    assert.deepEqual(calls[2][1], { id: "pkg-1", selected: true, selectedIds: [groups[1][0].id] });
    await assert.rejects(service.importPackage({ inspectionId: preview.inspectionId, objectIds: ["1"], allowReimport: true }), /Selection/);
    await assert.rejects(
      service.importPackage({ inspectionId: preview.inspectionId, packageIds: ["outside"], allowReimport: true }),
      /Selection/,
    );
    assert.equal(calls.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("unavailable temporary directory after native export preserves generated operation ID and acknowledgement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bt-missing-temp-"));
  const old = process.env.TMPDIR;
  const p = exportingPlatform();
  const service = new sdk.WshcmPackages(p.evaluator, { artifactDirectory: join(dir, "artifacts"), sharedDirectory: join(dir, "export") });
  try {
    process.env.TMPDIR = join(dir, "missing-parent");
    let failure;
    try {
      await service.exportPackage({ objectIds: ["9007199254740993"] });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof sdk.WshcmPackageError);
    assert.match(failure.message, /ENOENT/);
    assert.equal(failure.details.lastKnownOperation.status, "completed");
    assert.equal((await service.getOperation({ operationId: failure.details.operationId })).phase, "exported");
  } finally {
    if (old === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = old;
    await rm(dir, { recursive: true, force: true });
  }
});
for (const loseAck of [false, true])
  test(
    `real temporary cleanup failure preserves ${loseAck ? "primary structured failure" : "successful export result"}`,
    { skip: process.platform === "win32" || process.getuid?.() === 0 },
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "bt-cleanup-failure-"));
      const taskTmp = join(dir, "temp");
      await mkdir(taskTmp);
      const old = process.env.TMPDIR;
      const p = exportingPlatform();
      let restricted;
      const service = new sdk.WshcmPackages(
        {
          directPlatformCall: async (route, input) => {
            const wire = await p.evaluator.directPlatformCall(route, input);
            const body = JSON.parse(wire).body;
            if (body?.phase === "downloaded" && restricted === undefined) {
              const [entry] = await readdir(taskTmp);
              restricted = join(taskTmp, entry);
              await chmod(restricted, 0o500);
              if (loseAck) throw Error("lost export finalization acknowledgement");
            }
            return wire;
          },
        },
        { artifactDirectory: join(dir, "artifacts"), sharedDirectory: join(dir, "export") },
      );
      try {
        process.env.TMPDIR = taskTmp;
        if (loseAck) {
          let failure;
          try {
            await service.exportPackage({ objectIds: ["9007199254740993"] });
          } catch (error) {
            failure = error;
          }
          assert.ok(failure instanceof sdk.WshcmPackageError);
          assert.equal(failure.details.code, "TransportError");
          assert.equal(failure.details.status, "unknown");
          assert.equal(failure.details.lastKnownOperation.phase, "exported");
          assert.match(failure.message, /lost export finalization/);
          assert.match(failure.details.cleanupError, /EACCES|EPERM/);
          assert.equal((await service.getOperation({ operationId: failure.details.operationId })).status, "completed");
        } else {
          const result = await service.exportPackage({ objectIds: ["9007199254740993"] });
          assert.equal(result.status, "completed");
          assert.match(result.cleanupError, /EACCES|EPERM/);
          assert.ok((await readFile(result.artifact.localPath)).length);
          assert.equal((await service.getOperation({ operationId: result.operationId })).phase, "downloaded");
        }
      } finally {
        if (old === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = old;
        if (restricted) await chmod(restricted, 0o700);
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

for (const failure of ["missing", "unreadable", "corrupt"])
  test(`fresh SDK receipt recovery preserves unknown historical outcome for ${failure} storage`, async () => {
    let blocked;
    let p;
    p = platform({
      LoadFileData: (path) => {
        if (path === blocked) throw Error("permission denied");
        if (!p.files.has(path)) throw Error("missing");
        return p.files.get(path);
      },
    });
    const operationId = randomUUID();
    const service = new sdk.WshcmPackages(p.evaluator);
    const created = await service.saveSchema({ name: "owned-effect", operationId });
    assert.equal((await service.getSchema({ schemaId: created.schemaId })).name, "owned-effect");
    assert.equal((await service.getOperation({ operationId })).status, "completed");
    const path = `x-local://trash/boristype_packages/${operationId}/receipt.json`;
    if (failure === "missing") p.files.delete(path);
    if (failure === "corrupt") p.files.set(path, "{not JSON");
    if (failure === "unreadable") blocked = path;
    const before = new Map(p.files);
    const calls = p.calls;
    await assert.rejects(new sdk.WshcmPackages(p.evaluator).getOperation({ operationId }), (error) => {
      assert.equal(error.details.operationId, operationId);
      assert.equal(error.details.status, "unknown");
      assert.equal(error.details.code, "ReceiptUnavailable");
      assert.equal(error.details.phase, "receipt");
      assert.ok(error.details.message);
      return true;
    });
    assert.equal(p.calls, calls + 1);
    assert.equal(p.saves, 1);
    assert.equal(p.saved.find((s) => s.id === created.schemaId).name, "owned-effect");
    assert.deepEqual(p.files, before);
  });

test("uppercase operation handles are canonical before native dispatch and status lookup", async () => {
  const p = platform();
  const operationId = randomUUID();
  assert.equal(sdk.packageSchemas.saveSchema.safeParse({ name: "owned", operationId: operationId.toUpperCase() }).success, true);
  const service = new sdk.WshcmPackages(p.evaluator);
  const created = await service.saveSchema({ name: "owned", operationId: operationId.toUpperCase() });
  assert.equal(created.operation.operationId, operationId);
  const status = await new sdk.WshcmPackages(p.evaluator).getOperation({ operationId: operationId.toUpperCase() });
  assert.equal(status.operationId, operationId);
  assert.equal(status.status, "completed");
  assert.equal(p.saves, 1);
  const schemaId = "AbC_NativeKey";
  p.saved[0].id = schemaId;
  assert.equal((await service.getSchema({ schemaId })).schemaId, schemaId);
});

test("invalid new mutation input stays not dispatched, independently of historical receipt recovery", async () => {
  const p = platform();
  const service = new sdk.WshcmPackages(p.evaluator);
  await assert.rejects(async () => service.saveSchema({ name: "owned", operationId: "invalid" }));
  assert.equal(p.calls, 0);
  assert.equal(p.saves, 0);
  assert.equal(p.files.size, 0);
  const { packageNative } = await import("../build/hcm/packages/native.js");
  const { z } = await import("zod");
  await assert.rejects(packageNative(p.evaluator, { operation: "save", operationId: "invalid", name: "owned" }, z.unknown()), (error) => {
    assert.equal(error.details.code, "InvalidInput");
    assert.equal(error.details.phase, "validate");
    assert.equal(error.details.status, "not_attempted");
    return true;
  });
  assert.equal(p.calls, 1);
  assert.equal(p.saves, 0);
  assert.equal(p.files.size, 0);
});

test("preflight on schema readback retains the mutation receipt and cause", async () => {
  const p = platform();
  const failure = new sdk.WshcmDispatchError("probe did not complete", false);
  const service = new sdk.WshcmPackages({
    directPlatformCall: async (route, input) => {
      if (p.saves === 1) throw failure;
      return p.evaluator.directPlatformCall(route, input);
    },
  });
  const operationId = randomUUID();
  await assert.rejects(service.saveSchema({ name: "own", operationId }), (error) => {
    assert.equal(error.details.operationId, operationId);
    assert.ok(error.details.schemaId);
    assert.equal(error.details.lastKnownOperation?.status, "completed");
    assert.equal(error.details.lastKnownOperation.operationId, operationId);
    assert.equal(error.cause.cause, failure);
    assert.equal(error.details.status, "unknown");
    return true;
  });
  assert.equal(p.saves, 1);
});

test("inspection failures retain the latest acknowledged native receipt", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "bt-inspection-receipt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const localPath = join(directory, "input.zip");
  await writeFile(localPath, objectPackage());
  for (const failedStep of [
    "write_chunk",
    "lost seal response",
    "seal_upload",
    "preview",
    "mismatched preview",
    "malformed preview",
    "wrong receipt",
    "preview rejected",
  ]) {
    await t.test(failedStep, async () => {
      const operationId = randomUUID();
      const failure = new sdk.WshcmDispatchError("Simulated transport failure", failedStep === "lost seal response");
      const p = platform({
        FileSize: (path) => Buffer.byteLength(p.files.get(path)),
        Base64Encode: (bytes) => Buffer.from(bytes).toString("base64"),
        Base64Decode: (data) => Buffer.from(data, "base64"),
        LoadFileDataRange: (path, start, end) => Buffer.from(p.files.get(path)).subarray(start, end),
        PutFileDataRange: (path, _start, _end, bytes) => p.files.set(path, Buffer.concat([Buffer.from(p.files.get(path)), bytes])),
      });
      let acknowledged;
      const service = new sdk.WshcmPackages(
        {
          directPlatformCall: async (route, input) => {
            const step = input.operation;
            assert.ok(step);
            if (step === failedStep) throw failure;
            if (step === "preview") {
              if (failedStep === "preview rejected") {
                return JSON.stringify({
                  ok: false,
                  code: "Conflict",
                  message: "Context changed",
                  phase: "validate",
                  status: "not_attempted",
                });
              }
              const receipt = { ...acknowledged, operation: "preview", phase: "inspected", status: "completed", reportIds: ["77"] };
              if (failedStep === "wrong receipt") receipt.operationId = randomUUID();
              else acknowledged = receipt;
              return JSON.stringify({
                ok: true,
                body: { operation: receipt, serverVersion: "fixture", parts: failedStep === "malformed preview" ? null : [] },
              });
            }
            const wire = await p.evaluator.directPlatformCall(route, input);
            if (step === "seal_upload" && failedStep === "lost seal response") throw failure;
            if (step === "upload" || step === "seal_upload") acknowledged = JSON.parse(wire).body;
            return wire;
          },
        },
        { artifactDirectory: join(directory, "artifacts"), projectDirectory: directory },
      );
      await assert.rejects(service.inspectPackage({ operationId, localPath }), (error) => {
        assert.ok(acknowledged);
        assert.ok(error instanceof sdk.WshcmPackageError);
        assert.equal(error.details.operationId, operationId);
        assert.equal(error.details.status, "unknown");
        assert.deepEqual(error.details.lastKnownOperation, acknowledged);
        if (failedStep === "mismatched preview") assert.match(error.cause.message, /Native inspection identity mismatch/);
        else if (failedStep === "preview rejected") {
          assert.equal(error.details.code, "Conflict");
          assert.equal(error.details.phase, "validate");
          assert.equal(error.details.stepStatus, "not_attempted");
          assert.equal(error.cause.details.status, "not_attempted");
        } else if (failedStep === "malformed preview" || failedStep === "wrong receipt") {
          assert.equal(error.details.code, "TransportError");
          assert.equal(error.cause.name, "ZodError");
        } else {
          assert.equal(error.details.code, "TransportError");
          if (!failure.dispatched) {
            assert.equal(error.details.stepStatus, "not_attempted");
            assert.equal(error.cause.cause, failure);
          } else assert.equal(error.cause, failure);
        }
        return true;
      });
      if (failedStep === "lost seal response") assert.equal((await service.getOperation({ operationId })).phase, "uploaded");
    });
  }
});

test("package ZIPs round-trip at shared and project paths without overwriting files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bt-package-paths-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectDirectory = join(dir, "project");
  const sharedDirectory = join(dir, "shared");
  await mkdir(join(projectDirectory, "release"), { recursive: true });
  const p = exportingPlatform();
  const service = new sdk.WshcmPackages(p.evaluator, {
    projectDirectory,
    sharedDirectory,
    artifactDirectory: join(dir, "artifacts"),
  });
  for (const outputPath of [undefined, "agents.zip", "release/agents.zip"]) {
    const result = await service.exportPackage({ objectIds: ["9007199254740993"], outputPath });
    const destination = outputPath ? join(projectDirectory, outputPath) : join(sharedDirectory, "packages", result.operationId + ".zip");
    assert.equal(result.file.path, destination);
    assert.equal((await service.getOperation({ operationId: result.operationId })).file.path, destination);
    assert.deepEqual(await readFile(destination), await readFile(result.artifact.localPath));
    assert.notEqual(destination, result.artifact.localPath);
    const calls = p.calls;
    await assert.rejects(service.exportPackage({ objectIds: ["1"], outputPath: destination }), /already exists/i);
    assert.equal(p.calls, calls);
    await writeFile(destination, "bad archive");
    await assert.rejects(service.inspectPackage({ localPath: outputPath ?? destination }), /InvalidPackage/);
    assert.equal(p.calls, calls);
    assert.deepEqual(await service.artifacts.get(result.artifact.artifactId), result.artifact);
  }
  if (process.platform !== "win32") await symlink(dir, join(projectDirectory, "link"));
  for (const path of [
    "../outside.zip",
    join(dir, "outside.zip"),
    "release/script.js",
    ...(process.platform === "win32" ? [] : ["link/outside.zip"]),
  ]) {
    const calls = p.calls;
    await assert.rejects(service.exportPackage({ objectIds: ["1"], outputPath: path }), /ExportPathDenied/);
    assert.equal(p.calls, calls);
  }
});

test("a destination claimed during export keeps its contents and the recoverable private artifact", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bt-export-collision-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outputPath = join(dir, "ready.zip");
  const platform = exportingPlatform();
  let first = true;
  const service = new sdk.WshcmPackages(
    {
      directPlatformCall: async (route, input) => {
        if (first) {
          first = false;
          await writeFile(outputPath, "other publisher", { flag: "wx" });
        }
        return platform.evaluator.directPlatformCall(route, input);
      },
    },
    { projectDirectory: dir, artifactDirectory: join(dir, "private") },
  );
  const operationId = randomUUID();
  await assert.rejects(
    service.exportPackage({ objectIds: ["9007199254740993"], operationId, outputPath }),
    (error) => error.details.code === "ExportWriteError" && error.details.lastKnownOperation.operationId === operationId,
  );
  const receipt = await service.getOperation({ operationId });
  assert.ok(receipt.artifact);
  assert.equal(receipt.file, undefined);
  assert.deepEqual(await readFile(receipt.artifact.localPath), objectPackage());
  assert.equal(await readFile(outputPath, "utf8"), "other publisher");
  assert.deepEqual((await readdir(dir)).sort(), ["private", "ready.zip"]);
});

test("dependency check uses the entire membership for each source page without exporting or adding objects", async () => {
  const a = "9007199254740993",
    b = "9007199254740994",
    c = "9007199254740995";
  const service = new sdk.WshcmPackages({
    directObjectRead: async (op, request) => {
      assert.equal(op, "object_links");
      assert.equal(request.includePageMembers, true);
      assert.deepEqual(request.sourceIds, [a]);
      const link = { sourceId: a, sourceType: "web_mode", field: "code", catalog: "override_web_templates", basis: "member" };
      return JSON.stringify({
        sourceIds: [a],
        unreadableIds: [],
        links: [
          { ...link, targetId: b },
          { ...link, targetId: c },
        ],
        fields: 5,
        bytes: 0,
        more: false,
        limited: false,
      });
    },
  });
  const result = await service.checkDependencies({ objectIds: [a, b], limit: 1 });
  assert.deepEqual(result.missingIds, [c]);
  assert.deepEqual(
    result.links.map((l) => l.included),
    [true, false],
  );
  assert.equal(result.nextOffset, 1);
  assert.ok(result.incomplete);
  for (const input of [
    {},
    { objectIds: [a], schemaId: "x" },
    { objectIds: [a], includeRelatedObjects: true },
    { objectIds: [a], limit: 51 },
  ]) {
    await assert.rejects(service.checkDependencies(input));
  }
});

test("ZIP dependencies distinguish missing pages, unreadable IDs and objects already included", async () => {
  const { PackageContents, comparePackagePage } = await import("../build/hcm/packages/compare.js");
  const contents = new PackageContents();
  const type = "override_web_template";
  contents.visit(
    "1",
    type,
    "<override_web_template><id>1</id><mode>page</mode><parent_id>2</parent_id><wvars><wvar><name>macro_stack_vertical.__service__zones</name><value>[3,4]</value></wvar></wvars></override_web_template>",
    "",
  );
  contents.visit("2", type, "", "");
  const probe = {
    directObjectRead: async (_op, input) => {
      if (input.id === "1")
        return JSON.stringify({
          id: "1",
          status: "new",
          xml: "",
          schemaXml: '<override_web_template><parent_id TYPE="integer" FOREIGN-ARRAY="override_web_templates"/></override_web_template>',
        });
      if (input.id) return JSON.stringify({ id: input.id, status: "unknown" });
      assert.deepEqual(input.ids, ["3", "4"]);
      return JSON.stringify({ missing: ["3"], unreadable: ["4"], missingMode: input.mode === "page", ambiguousMode: false });
    },
  };
  const items = ["1", "2"].map((id) => ({ kind: "object", id, type }));
  await comparePackagePage(probe, contents, items);
  assert.deepEqual(items[0].comparison, {
    status: "new",
    changedFields: undefined,
    incomplete: true,
    missingIds: ["3"],
    unreadableIds: ["4"],
    missingMode: "page",
  });
  contents.visit("5", "web_mode", "", "page");
  contents.xml.set("2", "<override_web_template><id>2</id></override_web_template>");
  await comparePackagePage(probe, contents, items);
  assert.equal(items[0].comparison.missingMode, undefined);
  assert.deepEqual(items[1].comparison, { status: "unknown", incomplete: true });
});

test("status never initializes target storage and receipt readers see the last complete version", async () => {
  const visiblePhases = [];
  const p = platform({
    LdsCurUserID: 42n,
    PutFileData(path, value) {
      assert.ok(!path.endsWith("/receipt.json"));
      p.files.set(path, value);
      if (path.endsWith("/receipt.json.tmp")) {
        const previous = p.files.get(path.slice(0, -4));
        visiblePhases.push(previous && JSON.parse(previous).phase);
      }
    },
  });
  const library = await readFile(new URL("../resources/package-operation.bs", import.meta.url), "utf8");
  const operationId = randomUUID();
  const call = (input) =>
    p.evaluator.eval(library + "\nreturn BtDirectPackage(" + JSON.stringify(JSON.stringify({ operationId, ...input })) + ", false);");
  const missing = JSON.parse(await call({ operation: "status" }));
  assert.equal(missing.status, "unknown");
  assert.equal(missing.code, "ReceiptUnavailable");
  assert.equal(p.files.size, 0);
  assert.equal(JSON.parse(await call({ operation: "save", name: "new" })).ok, true);
  assert.equal(JSON.parse(await call({ operation: "status" })).body.status, "completed");
  assert.deepEqual(visiblePhases, [undefined, "prepared", "recheck", "save"]);
  assert.ok(!p.files.has(`x-local://trash/boristype_packages/${operationId}/receipt.json.tmp`));
});
