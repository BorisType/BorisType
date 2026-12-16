import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { WshcmApi } from "../build/index.js";

const id = "9007199254740993",
  parent = "9007199254740994";
const leaf = (Name, Value, ForeignArrayCodeStr = "cost_centers") => ({
  Name,
  Type: "integer",
  ChildNum: 0,
  Value: BigInt(Value),
  HasValue: true,
  ForeignArrayCodeStr,
});
const group = (Name, ...children) => ({ Name, Type: "", ChildNum: children.length, ...children });
const root = group(
  "cost_center",
  leaf("id", id, ""),
  leaf("parent_id", parent),
  group("rows", group("row", leaf("owner", parent)), group("row", leaf("owner", id))),
);
function setup(direct = true, doc = root) {
  let count = 0;
  const context = {
    ArrayCount: (a) => a.length,
    ArrayRange: (a, i, n) => a.slice(i, i + n),
    ArraySelectAll: (a) => a,
    ParseJson: JSON.parse,
    EncodeJson: JSON.stringify,
    StrLen: (s) => Buffer.byteLength(s),
    GetObjectProperty: (o, n) => ({ IsMultiElem: n === "row" }),
    Int: BigInt,
    StrInt: String,
    UrlFromDocID: String,
    OpenDoc: (key) => {
      if (key !== id) throw new Error("unavailable");
      return { TopElem: doc, DocID: BigInt(key) };
    },
    XQuery: () => [id, parent].map((k) => ({ id: { Value: BigInt(k) } })),
  };
  const evaluate = (source) => {
    count++;
    return runInNewContext("(()=>{" + source + "\n})()", context, { timeout: 1000 });
  };
  const api = new WshcmApi({
    eval: direct ? () => assert.fail("unexpected interpreter") : evaluate,
    directObjectRead: direct
      ? async (op, input) => {
          assert.equal(op, "object_links");
          return evaluate(
            readFileSync(new URL("../resources/object-links.bs", import.meta.url), "utf8") +
              "\nreturn BtObjectLinks(" +
              JSON.stringify(JSON.stringify(input)) +
              ");",
          );
        }
      : undefined,
  });
  return { objects: api.objects, calls: () => count };
}
for (const direct of [false, true])
  test("XMD references and bounded usages preserve evidence " + direct, async () => {
    const { objects } = setup(direct);
    const refs = await objects.references({ id });
    assert.deepEqual(
      refs.links.map((l) => [l.field, l.targetId]),
      [
        ["parent_id", parent],
        ["rows/row[1]/owner", parent],
        ["rows/row[2]/owner", id],
      ],
    );
    assert.equal(refs.links[0].basis, "xmd");
    assert.equal(refs.links[0].catalog, "cost_centers");
    assert.equal(refs.incomplete, false);
    assert.equal("readToken" in refs, false);
    const usages = await objects.usages({ id: parent, sourceIds: [id, parent] });
    assert.deepEqual(usages.links, refs.links.slice(0, 2));
    assert.deepEqual(usages.unreadableIds, [parent]);
    assert.equal(usages.incomplete, true);
    const page = await objects.usages({ id: parent, catalog: "cost_centers", limit: 1 });
    assert.equal(page.nextOffset, 1);
    assert.equal(page.incomplete, true);
    assert.deepEqual(page.scope.sourceIds, [id]);
  });
test("usages requires an explicit, finite scope", async () => {
  const { objects, calls } = setup();
  for (const options of [
    {},
    { catalog: "a return $a" },
    { sourceIds: [id], catalog: "x" },
    { sourceIds: [] },
    { sourceIds: [id], offset: 1 },
    { catalog: "x", limit: 51 },
    { sourceIds: [id, id] },
  ])
    await assert.rejects(objects.usages({ id, ...options }));
  assert.equal(calls(), 0);
});

test("limits disclose omitted links, expression arrays and unreadable documents", async () => {
  const many = group("many", ...Array.from({ length: 260 }, (_, i) => leaf("field" + i, parent)));
  const partial = await setup(true, many).objects.references({ id });
  assert.equal(partial.links.length, 256);
  assert.ok(partial.limited && partial.incomplete);
  const expression = await setup(true, group("cost_center", leaf("item", parent, "common.types"))).objects.references({ id });
  assert.deepEqual(expression.links, []);
  assert.ok(expression.incomplete);
  assert.equal(expression.skipped, 1);
  const missing = await setup().objects.references({ id: parent });
  assert.deepEqual(missing.unreadableIds, [parent]);
  assert.ok(missing.incomplete);
});

test("catalog scan never recommends an offset beyond the accepted range", async () => {
  const api = new WshcmApi({
    directObjectRead: async () =>
      JSON.stringify({ sourceIds: [id], links: [], unreadableIds: [], fields: 1, bytes: 0, more: true, limited: false }),
  });
  const result = await api.objects.usages({ id: parent, catalog: "cost_centers", offset: 1000000, limit: 1 });
  assert.equal(result.nextOffset, null);
  assert.equal(result.limited, true);
  assert.equal(result.incomplete, true);
});

test("page codes and known zone references are separate from free text", async () => {
  const data = {
    sourceId: id,
    sourceType: "override_web_template",
    modeId: parent,
    values: [
      { name: "macro_stack_vertical.__service__zones", value: '["0x0020000000000002","9007199254740993"]' },
      { name: "macro_stack_horizontal.__service__zones", value: "[[9007199254740994],[]]" },
      { name: "macro_tabs.__service__zones", value: "malformed" },
      { name: "block_container.owt_id", value: "9007199254740994" },
    ],
    matches: [],
  };
  const api = new WshcmApi({
    directObjectRead: async (op, request) =>
      JSON.stringify({
        sourceIds: [id],
        unreadableIds: [],
        fields: 1,
        bytes: 0,
        more: false,
        limited: false,
        links: [],
        templates: [{ ...data, matches: request.targetId ? ["note"] : [] }],
      }),
  });
  const refs = await api.objects.references({ id });
  assert.deepEqual(
    refs.links.map((l) => [l.basis, l.targetId]),
    [
      ["mode", parent],
      ["wvar", parent],
      ["wvar", id],
      ["wvar", parent],
      ["wvar", parent],
    ],
  );
  assert.equal(refs.skipped, 1);
  const page = await api.objects.usages({ id: parent, sourceIds: [id] });
  assert.equal(page.links.length, 4);
  assert.ok(page.links.every((l) => l.targetId === parent));
  assert.deepEqual(page.textMatches, [{ sourceId: id, sourceType: data.sourceType, field: "wvars/note" }]);
});

test("breadth first walk terminates on cycles and does not expand a document twice", async () => {
  const calls = [];
  const api = new WshcmApi({
    directObjectRead: async (op, { sourceIds }) => {
      calls.push(sourceIds);
      return JSON.stringify({
        sourceIds,
        unreadableIds: [],
        fields: 1,
        bytes: 0,
        more: false,
        limited: false,
        links: sourceIds.map((sourceId) => ({
          sourceId,
          sourceType: "cost_center",
          field: "parent_id",
          catalog: "cost_centers",
          basis: "xmd",
          targetId: sourceId === id ? parent : id,
        })),
      });
    },
  });
  const graph = await api.objects.references({ id, depth: 4 });
  assert.deepEqual(calls, [[id], [parent]]);
  assert.deepEqual(graph.cycles, [[id, parent, id]]);
  assert.deepEqual(graph.scope.sourceIds, [id, parent]);
  const short = await api.objects.references({ id, depth: 3, maxObjects: 1 });
  assert.equal(short.incomplete, true);
  assert.equal(short.limited, true);
  await assert.rejects(api.objects.references({ id, depth: 6 }));
});
