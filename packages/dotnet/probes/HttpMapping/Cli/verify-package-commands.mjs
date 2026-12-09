// Opt-in acceptance on a disposable HCM node with the Kestrel component installed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WshcmApi, WshcmClient } from "../../../../ws-client/build/index.js";
import { zip as makeZip } from "../../../../ws-client/test/helpers/package-fixtures.mjs";
import { directTestProxy } from "./direct-test-proxy.mjs";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD for a disposable stand");
const port = Number(process.env.WSHCM_PORT ?? 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const cwd = await mkdtemp(join(tmpdir(), "btc-package-commands-"));
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const client = new WshcmClient({ transport: "soap", host, port, overHttps, username, password });
const evaluator = client.createEvaluator();
const api = new WshcmApi(evaluator);
const marker = "btc-package-" + randomUUID();
const ids = [];
const zip = "objects.zip";
const namedSource = "x-local://custom/" + marker + ".zip";
const namedBytes = makeZip([{ name: "note.txt", data: marker }]).toString("base64");
const namedSourcePath = "UrlToFilePath(" + JSON.stringify(namedSource) + ")";
let ownsNamedSource = false;
const proxy = await directTestProxy({ host, port, overHttps }, ["packages"]);

async function run(...args) {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, "packages", ...args, "--json"], {
    cwd,
    env: { ...process.env, HOME: cwd, USERPROFILE: cwd },
    timeout: 90000,
  });
  return { result: JSON.parse(stdout), stderr };
}

async function getOwned(id) {
  const current = await api.objects.get({ id });
  assert.ok(current.xml.includes("<code>" + marker + "</code>"), "Fixture identity changed: " + id);
  return current;
}

try {
  await writeFile(
    join(cwd, "btconfig.properties"),
    ["host=127.0.0.1", `port=${proxy.port}`, "https=false", `username=${username}`, `password=${password}`, "transport=kestrel"].join("\n"),
    { mode: 0o600 },
  );
  await client.initialize();
  await evaluator.initialize();
  for (let index = 0; index < 2; index++) {
    const created = await api.objects.save({
      mode: "create",
      formUrl: "x-local://wtv/wtv_cost_center.xmd",
      xml: `<cost_center><code>${marker}</code><name>archived-${index}</name></cost_center>`,
    });
    ids.push(created.id);
  }
  // Use ordinary admin APIs only for setup/cleanup of this uniquely named fixture.
  assert.equal(await evaluator.eval(`return FilePathExists(${namedSourcePath});`), false);
  await evaluator.eval(`PutFileData(${namedSourcePath}, Base64Decode(${JSON.stringify(namedBytes)})); return true;`);
  ownsNamedSource = true;
  const namedFile = { code: marker, type: "custom_file", url: namedSource, baseUrl: "x-local://custom/" + marker + "/" };
  const schema = await api.packages.saveSchema({ name: marker, operationId: randomUUID(), settings: { files: [namedFile] } });
  try {
    const member = await api.packages.addObjects({ schemaId: schema.schemaId, revision: schema.revision, objectIds: [ids[1]] });
    const saved = await api.packages.getSchema({ schemaId: schema.schemaId });
    assert.equal(saved.name, marker);
    assert.equal(saved.revision, member.revision);
    assert.deepEqual(
      saved.objects.map((o) => o.id),
      [ids[1]],
    );
    assert.deepEqual(saved.settings.files, [namedFile]);
    const { result: named } = await run("export", "--schema", schema.schemaId, "--if-match", saved.revision, "--out", "named.zip");
    assert.equal(named.status, "completed");
    assert.deepEqual(
      named.objects.items.map((o) => o.id),
      [ids[1]],
    );
    const { result: namedPreview } = await run("inspect", "named.zip");
    assert.ok(namedPreview.items.some((item) => item.kind === "package" && item.packageId === marker && item.type === "custom_file"));
    assert.equal((await api.packages.getSchema({ schemaId: schema.schemaId })).revision, saved.revision);
  } finally {
    const current = await api.packages.getSchema({ schemaId: schema.schemaId });
    assert.equal(current.name, marker, "Only delete the named fixture created by this run");
    await api.packages.deleteSchema({ schemaId: schema.schemaId, revision: current.revision });
  }
  await writeFile(join(cwd, "all.txt"), ids.join("\n"));
  const { result: exported } = await run("export", "--ids", "all.txt", "--out", zip);
  assert.equal(exported.status, "completed");
  assert.deepEqual(exported.objects.items.map((item) => item.id).sort(), [...ids].sort());
  assert.equal(exported.file.path, join(cwd, zip));
  const sha256 = createHash("sha256")
    .update(await readFile(exported.file.path))
    .digest("hex");
  assert.equal(exported.artifact.sha256, sha256);

  const { result: preview } = await run("inspect", zip);
  assert.equal(preview.artifact.sha256, sha256);
  assert.deepEqual(
    preview.items
      .filter((item) => item.kind === "object")
      .map((item) => [item.id, item.conflict])
      .sort(),
    ids.map((id) => [id, false]).sort(),
  );
  const part = preview.items.find((item) => item.kind === "object" && item.id === ids[0]).packageId;
  for (const id of ids) {
    const { readToken } = await getOwned(id);
    const edit = await api.objects.patch({ id, readToken, xml: "<cost_center><name>after-export</name></cost_center>" });
    assert.equal(edit.changed, true);
  }
  await writeFile(join(cwd, "selected.json"), JSON.stringify([ids[0]]));
  const operationId = randomUUID();
  const beforeImport = proxy.verify();
  const { result: applied, stderr } = await run(
    "import",
    zip,
    "--ids",
    "selected.json",
    "--package-ids",
    part,
    "--operation-id",
    operationId,
  );
  const importRequests = proxy.verify() - beforeImport;
  // Start, the original bytes in chunks, seal, then one import.
  assert.equal(importRequests, 3 + Math.ceil(exported.artifact.sizeBytes / 262144));
  const importDigest = await evaluator.eval(
    `var root = 'x-local://trash/boristype_packages/';
     var source = ParseJson(LoadFileData(UrlToFilePath(root + '${operationId}/source.json')));
     return StrLowerCase(HexData(SHA256(LoadFileData(UrlToFilePath(root + source.sourceId + '/archive.zip')))));`,
  );
  assert.equal(importDigest, sha256);
  assert.match(stderr, new RegExp(operationId));
  assert.equal(applied.status, "completed");
  assert.equal(applied.operationId, operationId);
  assert.equal(applied.verification, "platform_report_only");
  assert.ok(applied.reportIds.length);
  assert.ok(applied.downloadIds.length);
  assert.match((await getOwned(ids[0])).xml, /<name>archived-0<\/name>/);
  assert.match((await getOwned(ids[1])).xml, /<name>after-export<\/name>/);
  const { result: receipt } = await run("status", operationId);
  assert.deepEqual(receipt, applied);
  // Import the other object from the same ZIP through SOAP, keeping the first object's latest edit.
  const first = await getOwned(ids[0]);
  await api.objects.patch({ id: ids[0], readToken: first.readToken, xml: "<cost_center><name>keep-first</name></cost_center>" });
  await writeFile(join(cwd, "selected.json"), JSON.stringify([ids[1]]));
  const { result: soapImport } = await run(
    "import",
    zip,
    "--ids",
    "selected.json",
    "--allow-reimport",
    "--transport",
    "soap",
    "--host",
    host,
    "--port",
    String(port),
    ...(overHttps ? ["--https"] : []),
  );
  assert.equal(soapImport.status, "completed");
  assert.match((await getOwned(ids[0])).xml, /<name>keep-first<\/name>/);
  assert.match((await getOwned(ids[1])).xml, /<name>archived-1<\/name>/);
  assert.deepEqual((await run("status", soapImport.operationId)).result, soapImport);

  const assetRoot = "x-local://custom/" + marker;
  const asset = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAAZWfqsAAAAASUVORK5CYII=", "base64");
  const descriptor = `<download_packages><download_package><id>${marker}</id><type>custom_file</type><url>media.zip</url><base_url>${assetRoot}/</base_url></download_package></download_packages>`;
  await writeFile(
    join(cwd, "media.zip"),
    makeZip([
      { name: "README.txt", data: "Supplemental information about this archive" },
      { name: "desc.xml", data: descriptor },
      { name: "media.zip", data: makeZip([{ name: "image.png", data: asset }]) },
    ]),
  );
  const path = JSON.stringify(assetRoot);
  assert.equal(await evaluator.eval(`return IsDirectory(UrlToFilePath(${path}));`), false);
  try {
    const { result: mediaPreview } = await run("inspect", "media.zip");
    assert.deepEqual(
      mediaPreview.items.filter((item) => item.kind === "package").map((item) => item.packageId),
      [marker],
    );
    const { result: files } = await run("import", "media.zip", "--include-files");
    assert.equal(files.status, "completed");
    assert.equal(
      await evaluator.eval(`return Base64Encode(LoadFileData(UrlToFilePath(${path} + '/image.png')));`),
      asset.toString("base64"),
    );
  } finally {
    await evaluator.eval(`var path = UrlToFilePath(${path}); if (IsDirectory(path)) DeleteDirectory(path);`);
  }
  console.log(
    JSON.stringify({
      directRequests: proxy.verify(),
      importRequests,
      namedSchemaFileExport: true,
      supplementaryReadmeIgnored: true,
      commands: ["export", "inspect", "import", "status"],
      importTransports: ["kestrel", "soap"],
      ids,
      sha256,
      operationId,
      mediaBytesVerified: true,
      selectedObjectRestored: true,
      unselectedObjectPreserved: true,
    }),
  );
} finally {
  try {
    if (ownsNamedSource) {
      assert.equal(await evaluator.eval(`return Base64Encode(LoadFileData(${namedSourcePath}));`), namedBytes);
      await evaluator.eval(`DeleteFile(${namedSourcePath}); return true;`);
    }
    for (const id of ids) {
      const { readToken } = await getOwned(id);
      const deleted = await api.objects.delete({ id, readToken });
      assert.equal(deleted.deleteStatus, "deleted");
    }
  } finally {
    try {
      assert.ok(await evaluator.close(), "Fixture evaluator cleanup unconfirmed");
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await proxy.close();
    }
  }
}
