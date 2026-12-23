import assert from "node:assert/strict";
import test from "node:test";
import { parseCustomFieldDeclaration } from "../build/index.js";

const file = "custom-fields/subdivision/common.xml";
const field = "<field><name>x</name><is_required>false</is_required><sheet_id/><entries/><view><conditions/></view></field>";
const wrap = (fields) => "<subdivision><fields>" + fields + "</fields></subdivision>";

test("partial fields clear only explicit values and pages precede the fields that reference them", () => {
  const xml = wrap(field).replace("</fields>", "</fields><sheets><sheet><id>x</id><title>02</title></sheet></sheets>");
  assert.deepEqual(parseCustomFieldDeclaration(file, xml), {
    scope: { objectType: "subdivision" },
    operations: [
      { op: "upsertPage", id: "x", set: { title: "02" } },
      { op: "upsertField", name: "x", set: { required: false, pageId: null, options: [], visibilityConditions: [] } },
    ],
  });
});

test("declaration rejects ambiguous scopes, unknown data and non-applicable plans", () => {
  for (const xml of [
    "<role/>",
    "<subdivision/>",
    "<subdivision><id>22</id></subdivision>",
    wrap(field + field),
    wrap(field.replace("false", "no")),
    wrap(field.replace("false", "<name>x</name>")),
    wrap(field.replace("<entries/>", "<remove/>")),
    wrap(field.replace("<entries/>", "<entries/><entries/>")),
    wrap(field.replace("<entries/>", "<entries><entry/></entries>")),
    wrap(field.replace("<entries/>", "<entries>text</entries>")),
    wrap(field.replace("<entries/>", "<constructor/>")),
    wrap(field.replace("<entries/>", "<__proto__/>")),
    wrap(field.replace("<field>", "<field bt-mode='remove'>")),
    "<!DOCTYPE subdivision>" + wrap(field),
    wrap(Array.from({ length: 101 }, (_, i) => field.replace(">x<", ">x" + i + "<")).join("")),
  ])
    assert.throws(() => parseCustomFieldDeclaration(file, xml));
  for (const name of ["0.xml", "-1.xml", "001.xml", "18446744073709551616.xml", "common.XML"]) {
    assert.throws(() => parseCustomFieldDeclaration(file.replace("common.xml", name), wrap(field)));
  }
  assert.throws(() => parseCustomFieldDeclaration(file.replace("common", "17"), wrap(field).replace("<fields>", "<id>18</id><fields>")));
});
