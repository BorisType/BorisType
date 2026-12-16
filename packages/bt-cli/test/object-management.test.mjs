import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { XMLParser } from "fast-xml-parser";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const id = "18446744073709551613";
const formUrl = "x-local://wtv/cost_center.xmd";
const xml = "<cost_center><name>Север</name></cost_center>\r\n";
const schemaXml = "<form><name TYPE='string'/></form>";
const snapshot = { ok: true, id, formUrl, root: "cost_center", xml, schemaXml };
const revision = createHash("sha256")
  .update(JSON.stringify([formUrl, schemaXml, xml]))
  .digest("hex");

async function fixture(t, handle, group = "objects") {
  const dir = await mkdtemp(join(tmpdir(), "btc-object-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests = [];
  const parser = new XMLParser({ htmlEntities: true, trimValues: false, parseTagValue: false });
  const server = createServer(async (req, res) => {
    if (req.method === "GET") return res.end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const call = parser.parse(body)["soap:Envelope"]["soap:Body"].CallMethod;
    if (call.MethodName !== "execute") return res.end('<ResultData><Result VALUE-TYPE="bool">1</Result></ResultData>');
    // The SDK embeds a serialized data argument into each fixed object operation.
    const arg = call.ArgData["arg-0"].match(/(?:ParseJson|BtReadRegistryPage|BtObjectLinks)\('(\{.+\})'\)\)*;\s*$/m)?.[1];
    if (!arg) return res.writeHead(400).end();
    const input = JSON.parse(JSON.parse('"' + arg.replaceAll("\\'", "'") + '"'));
    requests.push(input);
    const reply = handle(input);
    if (!reply) return res.destroy();
    const wire = JSON.stringify(JSON.stringify(reply)).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    res.end('<ResultData><Result VALUE-TYPE="string">' + wire + "</Result></ResultData>");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const run = (...args) =>
    promisify(execFile)(
      process.execPath,
      [cli, group, ...args, "--transport", "soap", "--host", "127.0.0.1", "--port", String(server.address().port)],
      { cwd: dir },
    );
  return { run, dir, requests, port: server.address().port };
}

test("objects references and usages keep their direction and exact IDs", async (t) => {
  const targetId = "9007199254740993";
  const link = { sourceId: id, sourceType: "cost_center", field: "parent_id", targetId, catalog: "cost_centers", basis: "xmd" };
  const { run, requests } = await fixture(t, () => ({
    sourceIds: [id],
    links: [link],
    unreadableIds: [],
    fields: 4,
    bytes: 155,
    limited: false,
    more: false,
  }));
  const result = JSON.parse((await run("references", id, "--depth", "2", "--max-objects", "1", "--json")).stdout);
  assert.deepEqual(result.links, [link]);
  assert.equal(result.limited, true);
  assert.equal(result.scope.depth, 2);
  assert.match((await run("usages", targetId, "--sources", id)).stdout, /parent_id/);
  assert.deepEqual(
    requests.map((r) => r.targetId),
    ["", targetId],
  );
});

test("objects get and form preserve exact UTF-8 XML and never overwrite the selected local path", async (t) => {
  const { run, dir } = await fixture(t, ({ operation }) =>
    operation === "get_form" ? { ok: true, formUrl, root: "cost_center", xml: schemaXml } : snapshot,
  );
  assert.equal((await run("get", id)).stdout, xml);
  assert.deepEqual(JSON.parse((await run("get", id, "--json")).stdout), { id, formUrl, root: "cost_center", xml, revision });
  const exported = JSON.parse((await run("form", formUrl, "--out", "schema.xmd", "--json")).stdout);
  assert.equal(exported.path, join(dir, "schema.xmd"));
  assert.equal(exported.xml, undefined);
  assert.equal(await readFile(exported.path, "utf8"), schemaXml);
  await assert.rejects(run("get", id, "--out", "schema.xmd"), (e) => e.code === 1 && e.stdout === "" && /exist/i.test(e.stderr));
  assert.equal(await readFile(exported.path, "utf8"), schemaXml);
});

test("object mutations send one operation by ID and let the node enforce the optional revision", async (t) => {
  const savedXml = "<cost_center><name>Юг</name></cost_center>";
  const { run, requests, dir } = await fixture(t, (input) => {
    if (input.operation === "get_object") return snapshot;
    const trash = !input.operation;
    if (input.ifMatch && input.ifMatch !== revision)
      return {
        ok: false,
        id,
        phase: "validate",
        [trash ? "deleteStatus" : "writeStatus"]: "not_attempted",
        error: { code: "Conflict", message: "Object revision mismatch" },
      };
    if (trash) return { ok: true, id, mode: "trash", deleteStatus: "deleted" };
    const saved = { ok: true, id, formUrl, root: "cost_center", xml: savedXml, writeStatus: "saved" };
    return input.operation === "patch_object"
      ? { ...saved, dryRun: input.dryRun, changed: true, writeStatus: input.dryRun ? "not_attempted" : "saved" }
      : saved;
  });
  const inputXml = "<cost_center><name>Юг</name></cost_center>\n";
  await writeFile(join(dir, "input.xml"), inputXml);
  const preview = JSON.parse(
    (await run("patch", id, "--from", "input.xml", "--dry-run", "--if-match", revision.toUpperCase(), "--json")).stdout,
  );
  assert.deepEqual(
    [preview.id, preview.changed, preview.dryRun, preview.writeStatus, preview.xml],
    [id, true, true, "not_attempted", savedXml],
  );
  const replaced = JSON.parse((await run("replace", id, "--from", "input.xml", "--json")).stdout);
  assert.deepEqual([replaced.id, replaced.writeStatus, replaced.xml], [id, "saved", savedXml]);
  const stale = "0".repeat(64);
  for (const command of ["patch", "replace", "trash"]) {
    await assert.rejects(
      run(command, id, ...(command === "trash" ? [] : ["--from", "input.xml"]), "--if-match", stale),
      (error) => error.code === 1 && /revision/i.test(error.stderr),
    );
  }
  assert.deepEqual(JSON.parse((await run("trash", id, "--json")).stdout), { id, mode: "trash", deleteStatus: "deleted" });
  assert.deepEqual(
    requests.map((r) => [r.operation ?? "trash", r.id, r.byId, r.ifMatch]),
    [
      ["patch_object", id, true, revision],
      ["save_object", id, true, undefined],
      ["patch_object", id, true, stale],
      ["save_object", id, true, stale],
      ["trash", id, true, stale],
      ["trash", id, true, undefined],
    ],
  );
  for (const req of requests) {
    assert.ok(!("expected" in req || "readToken" in req || "schemaXml" in req));
    if (req.operation) assert.equal(req.xml, inputXml);
  }
  const created = await run("create", "--from", "input.xml", "--form", formUrl);
  assert.match(created.stdout, new RegExp(id));
  assert.ok(created.stdout.includes(savedXml));
  assert.equal(requests.at(-1).mode, "create");
  assert.equal(requests.at(-1).formUrl, formUrl);
});

test("objects copy prints the fresh decimal ID and accepts only the source ID", async (t) => {
  const ids = ["9007199254740997", "9007199254740999"];
  let copies = 0;
  const { run, requests } = await fixture(t, () => ({ ok: true, id: ids[copies++], writeStatus: "saved" }));
  assert.equal((await run("copy", id)).stdout.trimEnd(), ids[0]);
  assert.deepEqual(JSON.parse((await run("copy", id, "--json")).stdout), { id: ids[1] });
  assert.deepEqual(requests, [
    { operation: "copy_object", id },
    { operation: "copy_object", id },
  ]);
});

test("page-types copy sends one LPE operation and prints the new page ID", async (t) => {
  const newId = "9007199254740997";
  const { run, requests } = await fixture(t, () => ({ ok: true, id: newId, writeStatus: "saved" }), "page-types");
  assert.equal((await run("copy", id, "--code", "course-2")).stdout, newId + "\n");
  const name = "Курсы «Осень»";
  assert.deepEqual(JSON.parse((await run("copy", id, "--code", "course-3", "--name", name, "--json")).stdout), { id: newId });
  await assert.rejects(run("copy", id), /--code/);
  await assert.rejects(run("copy", id, "--code", "bad code"));
  assert.deepEqual(requests, [
    { operation: "copy_page_type", id, code: "course-2" },
    { operation: "copy_page_type", id, code: "course-3", name },
  ]);
});

test("types and data-types preserve paging, catalog forms, and both sides of a relation", async (t) => {
  const { run, requests } = await fixture(t, (input) =>
    "kind" in input
      ? {
          ok: true,
          offset: 2,
          limit: 1,
          total: 3,
          sources: { exchangeObjectTypes: "not_requested", registeredCatalogs: "available" },
          items: [{ kind: "catalog", name: "cost_centers", isCustom: false, objectType: "cost_center", formUrl }],
        }
      : {
          ok: true,
          offset: 0,
          limit: 100,
          total: 1,
          items: [{ id, code: "link", name: "Assigned", primaryObjectType: "collaborator", secondaryObjectType: "cost_center" }],
        },
  );
  const page = await run("types", "--kind", "catalog", "--object-type", "cost_center", "--offset", "2", "--limit", "1");
  assert.ok(page.stdout.includes("cost_centers") && page.stdout.includes(formUrl));
  const data = JSON.parse(
    (await run("data-types", "--primary-object-type", "collaborator", "--secondary-object-type", "cost_center", "--json")).stdout,
  );
  assert.equal(data.items[0].id, id);
  assert.deepEqual(requests, [
    { offset: 2, limit: 1, kind: "catalog", objectType: "cost_center" },
    { offset: 0, limit: 100, objectType: "", primaryObjectType: "collaborator", secondaryObjectType: "cost_center" },
  ]);
});

test("objects pull creates a guarded project declaration at the exact decimal ID", async (t) => {
  const raw = "<cost_center><id>0xFFFFFFFFFFFFFFFD</id><name>А &amp; Б</name><doc_info><name>service</name></doc_info></cost_center>";
  const { run, dir, requests } = await fixture(t, () => ({ ...snapshot, xml: raw }));
  const result = JSON.parse((await run("pull", id, "--json")).stdout);
  const path = join(dir, "objects", "cost_center", id + ".xml");
  assert.equal(result.file.path, path);
  assert.equal(result.id, id);
  assert.equal("readToken" in result, false);
  assert.equal(await readFile(path, "utf8"), raw.replace("<doc_info><name>service</name></doc_info>", ""));
  await writeFile(path, "my changes");
  await assert.rejects(run("pull", id), /already exists/);
  assert.equal(await readFile(path, "utf8"), "my changes");
  assert.deepEqual(
    requests.map((r) => r.operation),
    ["get_object", "get_object"],
  );
});

test("objects diff reads the matching ID on both endpoints without issuing writes", async (t) => {
  const source = await fixture(t, () => ({ ...snapshot, schemaXml: "<cost_center/>" }));
  const other = await fixture(t, () => ({ ...snapshot, xml: xml.replace("Север", "Юг"), schemaXml: "<cost_center/>" }));
  await writeFile(join(other.dir, "btconfig.properties"), "transport=soap\nhost=127.0.0.1\nport=" + other.port + "\n");
  const p = JSON.parse((await source.run("diff", id, "--against", other.dir, "--json")).stdout);
  assert.deepEqual(p.changes, [{ kind: "changed", path: "name", before: "Север", after: "Юг" }]);
  for (const f of [source, other]) assert.deepEqual(f.requests, [{ id, operation: "get_object" }]);
});
