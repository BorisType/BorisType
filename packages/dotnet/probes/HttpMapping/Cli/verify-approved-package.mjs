// A local synthetic ZIP containing an empty <lists/> section exercises the deployment-approved branch.
// Only the exact synthetic fixture can be imported; ordinary file arguments are inspection-only.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WshcmApi, WshcmClient } from "../../../../ws-client/build/index.js";
import { inspectPackageArchive } from "../../../../ws-client/build/hcm/packages/archive.js";
import { zip } from "../../../../ws-client/test/helpers/package-fixtures.mjs";
import { directTestProxy } from "./direct-test-proxy.mjs";

const fixture = zip([
  {
    name: "update.xml",
    data: "<data><basic><id>btc-approved-list-preview</id><server_version>2025.2.1333 (2025-12-26)</server_version></basic><lists/></data>",
  },
]);
const args = process.argv.slice(2);
if (args.length === 2 && args[0] === "--write-fixture") {
  await writeFile(args[1], fixture, { flag: "wx" });
} else {
  const apply = args.length === 2 && args[0] === "--import-fixture";
  assert.ok(apply || args.length === 1, "Usage: verify-approved-package.mjs [--write-fixture | --import-fixture] <reviewed.zip>");
  const path = resolve(args.at(-1));
  const archive = await inspectPackageArchive(path);
  assert.ok(
    archive.packages.some((p) => p.hasLists || p.hasCustomTemplates || p.hasAccessRoles || p.type !== "objects"),
    "Use a fixture exercising a full-format section",
  );
  const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
  assert.ok(host && username && password);
  const cwd = await mkdtemp(join(tmpdir(), "btc-approved-inspect-"));
  const proxy = await directTestProxy({ host, port: Number(process.env.WSHCM_PORT || 80), overHttps: process.env.WSHCM_HTTPS === "true" }, [
    "packages",
  ]);
  try {
    await copyFile(path, join(cwd, "fixture.zip"));
    const source = await readFile(join(cwd, "fixture.zip"));
    if (apply) assert.ok(source.equals(fixture), "Only the byte-identical synthetic empty-lists fixture can be imported");
    const hash = createHash("sha256").update(source).digest("hex");
    const client = new WshcmClient({ host: "127.0.0.1", port: proxy.port, overHttps: false, username, password, transport: "kestrel" });
    const api = new WshcmApi(client.createEvaluator(), {}, { projectDirectory: cwd, sharedDirectory: join(cwd, "shared") });
    const preview = await api.packages.inspectPackage({ inputPath: "fixture.zip", limit: 1000 });
    assert.equal(preview.artifact.sha256, hash);
    const parts = preview.items.filter((i) => i.kind === "package");
    for (const item of parts) {
      const p = archive.packages.find((a) => a.id === item.packageId);
      assert.ok(p);
      assert.deepEqual(
        [item.type, item.hasCustomTemplates, item.hasAccessRoles, item.hasLists],
        [p.type, p.hasCustomTemplates, p.hasAccessRoles, p.hasLists],
      );
    }
    assert.ok(parts.length);
    assert.equal(preview.operation.status, "completed");
    assert.deepEqual((await api.packages.getOperation({ operationId: preview.operation.operationId })).status, "completed");
    let imported;
    if (apply) {
      const operationId = randomUUID();
      imported = await api.packages.importPackage({
        inspectionId: preview.inspectionId,
        operationId,
        includeLists: true,
        allowReimport: true,
        allowVersionMismatch: true,
      });
      assert.deepEqual(
        [imported.operationId, imported.operation, imported.status, imported.phase],
        [operationId, "import", "completed", "finished"],
      );
      assert.deepEqual(await api.packages.getOperation({ operationId }), imported);
    }
    console.log(
      JSON.stringify({ sha256: hash, status: preview.operation.status, parts: parts.length, imported, directRequests: proxy.verify() }),
    );
  } finally {
    await proxy.close();
    await rm(cwd, { recursive: true, force: true });
  }
}
