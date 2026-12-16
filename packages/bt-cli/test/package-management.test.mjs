import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { XMLParser } from "fast-xml-parser";
import { objectPackage } from "../../ws-client/test/helpers/package-fixtures.mjs";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const exactId = "9007199254740993";
const operationId = "94e29cd5-c83d-4399-8418-6ce5d7830e8d";
const archive = objectPackage();

async function stand(t) {
  const cwd = await mkdtemp(join(tmpdir(), "btc-package-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const requests = [];
  const receipts = new Map();
  const parser = new XMLParser({ parseTagValue: false, htmlEntities: true });
  const server = createServer(async (req, res) => {
    if (req.method === "GET") return res.end();
    let xml = "";
    for await (const part of req) xml += part;
    let result = '<Result VALUE-TYPE="bool">1</Result>';
    if (xml.includes("<MethodName>execute</MethodName>")) {
      // Read the final JSON argument from the stock package request, without executing the script.
      const script = parser.parse(xml)["soap:Envelope"]["soap:Body"].CallMethod.ArgData["arg-0"];
      const match = script.match(/BtPackageOperation\(ParseJson\('(.+?)'\)\)\)/);
      const request = JSON.parse(JSON.parse('"' + match[1] + '"'));
      requests.push(request);
      const op = request.operation;
      const receipt = {
        operationId: request.operationId,
        accountId: "1",
        targetId: "target-test-fixture",
        operation: op,
        phase: "finished",
        status: "completed",
        verification: "platform_report_only",
        error: "",
        reportIds: [],
        downloadIds: [],
      };
      let body;
      switch (op) {
        case "get":
          body = {
            snapshot: "<schemas/>",
            result: { schemaId: "release", name: "Release", objectCount: 0, settings: {}, objects: [], offset: 0, limit: 1 },
          };
          break;
        case "export":
          body = { sizeBytes: archive.length, requestedIds: [], requestedCustomTemplates: [], errors: [], operation: receipt };
          break;
        case "finish_export":
          body = { ...receipt, operation: "export", verification: "archive_membership" };
          break;
        case "read_chunk":
          body = { data: archive.subarray(request.start, request.end).toString("base64") };
          break;
        case "write_chunk":
          body = { sizeBytes: request.end };
          break;
        case "upload":
        case "seal_upload":
          body = { ...receipt, operation: "upload" };
          break;
        case "preview":
          body = {
            operation: receipt,
            serverVersion: "2025",
            parts: [
              { id: "pkg-one", type: "objects", versionMismatch: true, alreadyImported: false, objects: [{ id: exactId, conflict: true }] },
            ],
          };
          break;
        case "import":
          receipts.set(request.operationId, receipt);
          if (request.operationId === operationId) return res.destroy(); // Simulate a lost acknowledgement.
          body = receipt;
          break;
        case "status":
          body = receipts.get(request.operationId);
          break;
        default:
          throw Error("Unexpected fixture operation " + op);
      }
      result =
        '<Result VALUE-TYPE="string">' +
        JSON.stringify(JSON.stringify({ ok: true, body }))
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;") +
        "</Result>";
    }
    res.end("<ResultData>" + result + "</ResultData>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((done) => server.close(done)));
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd };
  const run = (...args) =>
    promisify(execFile)(
      process.execPath,
      [cli, "packages", ...args, "--host", "127.0.0.1", "--port", String(server.address().port), "--transport", "soap"],
      { cwd, env },
    );
  return { cwd, run, requests, env };
}

test("package export publishes the ZIP, preserves full ID precision and checks named schema revisions", async (t) => {
  const { cwd, requests, run } = await stand(t);
  await writeFile(join(cwd, "ids.txt"), exactId + "\n");
  const exported = JSON.parse(
    (await run("export", "--ids", "ids.txt", "--custom-templates", "subdivision", "--out", "release.zip", "--json")).stdout,
  );
  assert.deepEqual(requests.find((r) => r.operation === "export").objectIds, [exactId]);
  assert.deepEqual(requests.find((r) => r.operation === "export").customTemplates, ["subdivision"]);
  assert.equal(exported.file.storage, "project");
  assert.deepEqual(await readFile(exported.file.path), archive);
  const named = await run("export", "--schema", "release", "--out", "named.zip");
  assert.match(named.stdout, /named\.zip/);
  assert.equal(requests.filter((r) => r.operation === "export").at(-1).expected, "<schemas/>");
  await assert.rejects(
    run("export", "--schema", "release", "--if-match", "a".repeat(64), "--out", "other.zip"),
    (err) => err.code === 1 && /revision/i.test(err.stderr),
  );
  assert.equal(requests.filter((r) => r.operation === "export").length, 2);
});

test("package inspection reports page conflicts and a lost import can be found by its operation ID", async (t) => {
  const { cwd, requests, run, env } = await stand(t);
  await writeFile(join(cwd, "release.zip"), archive);
  await writeFile(join(cwd, "ids.json"), JSON.stringify([exactId]));
  const inspected = JSON.parse((await run("inspect", "release.zip", "--offset", "1", "--limit", "1", "--json")).stdout);
  assert.equal(inspected.total, 2);
  assert.match(inspected.artifact.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    inspected.items.map((item) => [item.id, item.conflict]),
    [[exactId, true]],
  );
  assert.equal(inspected.items[0].comparison, undefined);
  const compared = JSON.parse((await run("inspect", "release.zip", "--compare", "--json")).stdout);
  assert.equal(compared.limit, 25);
  assert.equal(compared.items[1].comparison.status, "conflict");
  // Import only needs read access to the ZIP, even when no temporary directory is available.
  env.TMPDIR = env.TEMP = env.TMP = join(cwd, "release.zip");
  const startImport = requests.length;
  await assert.rejects(
    run(
      "import",
      "release.zip",
      "--ids",
      "ids.json",
      "--package-ids",
      "pkg-one",
      "--allow-version-mismatch",
      "--skip-conflicting-ids",
      "--operation-id",
      operationId,
      "--json",
    ),
    (err) => err.code === 1 && err.stdout === "" && err.stderr.includes(operationId),
  );
  const transfer = requests.slice(startImport);
  assert.deepEqual(
    transfer.map((r) => r.operation),
    ["upload", "write_chunk", "seal_upload", "import"],
  );
  const imported = transfer.at(-1);
  assert.equal(imported.sourceId, transfer[0].operationId);
  assert.notEqual(imported.operationId, imported.sourceId);
  assert.deepEqual(imported.selectedObjects, { [exactId]: true });
  assert.equal(imported.allowVersionMismatch, true);
  assert.equal(imported.skipConflictingIds, true);
  assert.equal(imported.includeDeletions, false);
  const status = JSON.parse((await run("status", operationId, "--json")).stdout);
  assert.equal(status.status, "completed");
  assert.equal(status.operationId, operationId);
  const all = await run("import", "release.zip", "--json");
  const result = JSON.parse(all.stdout);
  assert.equal(result.status, "completed");
  assert.match(all.stderr, new RegExp("Import operation ID.*" + result.operationId));
  const lastImport = requests.filter((r) => r.operation === "import").at(-1);
  assert.equal(lastImport.operationId, result.operationId);
  assert.deepEqual(lastImport.selectedObjects, { [exactId]: true });
});

test("packages check refuses ambiguous composition before connecting", async (t) => {
  const { cwd, requests, run } = await stand(t);
  await writeFile(join(cwd, "ids.txt"), exactId);
  await assert.rejects(run("check", "--ids", "ids.txt", "--schema", "release"), /objectIds or schemaId/);
  assert.deepEqual(requests, []);
});
