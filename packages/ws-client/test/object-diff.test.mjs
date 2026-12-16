import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";
const id = "9007199254740993",
  root = "demo",
  formUrl = "x-local://wtv/demo.xmd";
const schemaXml =
  '<demo><method PARAM="a" PARAM="b" PROPERTY="1"/><id TYPE="integer"/><rows><row MULTIPLE="1" PRIMARY-KEY="key"><key TYPE="integer"/><title TYPE="string"/></row></rows><tag TYPE="string" MULTIPLE="1"/></demo>';
const row = (key, title) => "<row><key>" + key + "</key><title>" + title + "</title></row>";
const doc = (rows, tags = []) => "<demo><rows>" + rows.join("") + "</rows>" + tags.map((t) => "<tag>" + t + "</tag>").join("") + "</demo>";
const source = doc([row(id, "A"), row(2, "B")], ["1", "2"]);
const api = (xml = source) =>
  new WshcmApi({ directObjectRead: async () => JSON.stringify({ ok: true, id, root, formUrl, schemaXml, xml }) }).objects;
test("integer primary keys match across encodings, with order separate from field edits", async () => {
  const xml = doc([row(2, "C"), row("0x0020000000000001", "A")], ["2", "1"]);
  const result = await api().diff({ id, xml });
  assert.equal(result.equal, false);
  assert.deepEqual(
    result.changes.map((c) => c.path),
    ["rows/row", "rows/row[key=2]/title", "tag[1]", "tag[2]"],
  );
  assert.equal(result.changes[0].kind, "order");
  assert.deepEqual(result.changes[1], { path: "rows/row[key=2]/title", kind: "changed", before: "B", after: "C" });
  assert.deepEqual((await api().diff({ id, againstNode: true }, api(xml))).changes, result.changes);
});
test("top-level audit and verified ID excluded; duplicate keys, wrong identities and DTD fail", async () => {
  const xml = source.replace("<demo>", "<demo><id>" + id + "</id><doc_info><date>any</date></doc_info>");
  const r = await api(xml).diff({ id, xml: source });
  assert.equal(r.equal, true);
  assert.deepEqual(r.excluded, ["id", "doc_info"]);
  for (const invalid of [doc([row(1, "X"), row(1, "Y")]), xml.replace(id, "1"), "<!DOCTYPE demo><demo/>"])
    await assert.rejects(api().diff({ id, xml: invalid }));
});
test("large field changes are bounded and explicitly marked", async () => {
  const change = await api().diff({ id, xml: doc([row(id, "a".repeat(60000))]) });
  assert.equal(change.truncated, true);
  assert.ok(JSON.stringify(change).length < 10000);
});
