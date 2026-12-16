import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, mkdir, readdir, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WshcmApi } from "../build/index.js";
import { projectDeclaration } from "../build/hcm/object-xml.js";
const id = "9007199254740993",
  root = "cost_center";
const formUrl = "x-local://wtv/wtv_cost_center.xmd";
const xml =
  "<cost_center>\r\n <id>0x0020000000000001</id>\r\n <name>😀 &amp; a</name><nested><doc_info/></nested><![CDATA[<doc_info/>]]>\r\n <doc_info><user_id>777</user_id></doc_info>\r\n</cost_center>";
test("strip only the top-level audit element, preserving unrelated XML verbatim", () => {
  assert.equal(projectDeclaration(xml, root, id, formUrl), xml.replace("\r\n <doc_info><user_id>777</user_id></doc_info>", ""));
  assert.throws(() => projectDeclaration(xml, root, "123", formUrl));
  assert.throws(() => projectDeclaration(xml, "different", id, formUrl));
  assert.throws(() => projectDeclaration(xml.replace("</cost_center>", "<doc_info/></cost_center>"), root, id, formUrl));
});
test("pull admits a single project and never publishes through a linked directory", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "pull-object-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const a = join(base, "a"),
    b = join(base, "b");
  await mkdir(a);
  await mkdir(b);
  const api = (roots) =>
    new WshcmApi(
      { directObjectRead: async () => JSON.stringify({ ok: true, id, root, formUrl, xml, schemaXml: "<form/>" }) },
      {},
      { projectRoots: async () => roots },
    );
  for (const roots of [[], [a, b]]) await assert.rejects(api(roots).objects.pull({ id }), /one project root/);
  await symlink(b, join(a, "objects"), "junction");
  await assert.rejects(api([a]).objects.pull({ id }), /without links/);
  assert.deepEqual(await readdir(b), []);
  const service = api([b]);
  const race = await Promise.allSettled([service.objects.pull({ id }), service.objects.pull({ id })]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await readFile(join(b, "objects", root, id + ".xml"), "utf8"), projectDeclaration(xml, root, id, formUrl));
});
