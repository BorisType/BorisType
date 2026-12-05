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

async function fixture(t, handle) {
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
    const arg = call.ArgData["arg-0"].match(/(?:ParseJson|BtReadRegistryPage)\('(.+)'\)\)+;\s*$/)?.[1];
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
      [cli, "objects", ...args, "--transport", "soap", "--host", "127.0.0.1", "--port", String(server.address().port)],
      { cwd: dir },
    );
  return { run, dir, requests };
}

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

test("mutations acquire their own snapshot, honor its full revision, and return the server readback", async (t) => {
  const savedXml = "<cost_center><name>Юг</name></cost_center>";
  let currentSchema = schemaXml;
  const { run, requests, dir } = await fixture(t, (input) => {
    if (input.operation === "get_object") return { ...snapshot, schemaXml: currentSchema };
    if (!input.operation) return { ok: true, id, mode: "trash", deleteStatus: "deleted" };
    const saved = { ok: true, id, formUrl, root: "cost_center", xml: savedXml, writeStatus: "saved" };
    return input.operation === "patch_object"
      ? { ...saved, dryRun: input.dryRun, changed: true, writeStatus: input.dryRun ? "not_attempted" : "saved" }
      : saved;
  });
  const inputXml = "<cost_center><name>Юг</name></cost_center>\n";
  await writeFile(join(dir, "input.xml"), inputXml);
  const preview = JSON.parse((await run("patch", id, "--from", "input.xml", "--dry-run", "--if-match", revision, "--json")).stdout);
  assert.deepEqual(
    [preview.id, preview.changed, preview.dryRun, preview.writeStatus, preview.xml],
    [id, true, true, "not_attempted", savedXml],
  );
  assert.deepEqual(
    requests.map((r) => r.operation),
    ["get_object", "patch_object"],
  );
  assert.deepEqual(requests[1].expected, { xml, formUrl, schemaXml });
  assert.equal(requests[1].xml, inputXml);
  currentSchema = "<form/>";
  const count = requests.length;
  await assert.rejects(
    run("replace", id, "--from", "input.xml", "--if-match", revision),
    (e) => e.code === 1 && /revision/i.test(e.stderr),
  );
  assert.deepEqual(
    requests.slice(count).map((r) => r.operation),
    ["get_object"],
  );
  const replaced = JSON.parse((await run("replace", id, "--from", "input.xml", "--json")).stdout);
  assert.deepEqual([replaced.id, replaced.writeStatus, replaced.xml], [id, "saved", savedXml]);
  const created = await run("create", "--from", "input.xml", "--form", formUrl);
  assert.match(created.stdout, new RegExp(id));
  assert.ok(created.stdout.includes(savedXml));
  assert.equal(requests.at(-1).mode, "create");
  assert.equal(requests.at(-1).formUrl, formUrl);
  assert.deepEqual(JSON.parse((await run("trash", id, "--json")).stdout), { id, mode: "trash", deleteStatus: "deleted" });
  assert.equal(requests.at(-2).operation, "get_object");
  assert.deepEqual(requests.at(-1), { id, formUrl, xml, schemaXml: currentSchema });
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
