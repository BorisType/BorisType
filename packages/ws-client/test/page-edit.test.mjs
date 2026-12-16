import assert from "node:assert/strict";
import { test } from "node:test";
import { planPageEdit, pageEditInput } from "../build/hcm/page-edit.js";
import { WshcmApi } from "../build/index.js";
const id = "123",
  root = "9007199254740993",
  a = "9007199254740994",
  b = "9007199254740995",
  templateId = "42";
const stack = "macro_stack_vertical.__service__zones";
const block = (id, parentId) => ({
  id,
  templateId,
  code: "",
  parentId,
  zone: "main",
  weight: 10,
  settings: [],
  layout: null,
  children: [],
  siteId: null,
  designId: null,
  enabled: true,
});
const tree = {
  id,
  code: "demo",
  revision: "a".repeat(64),
  incomplete: false,
  issues: [],
  blocks: [{ ...block(root, null), layout: stack, children: [[a, b]] }, block(a, root), block(b, root)],
  zones: [{ name: "main", ids: [root] }],
};
const plan = (change) => planPageEdit(tree, pageEditInput.parse({ id, change }).change);
test("insertion and move preserve exact IDs and only update affected placements", () => {
  const p = plan({ action: "insert", templateId, parentId: root, position: 2 });
  assert.equal(p.updates.length, 2);
  assert.deepEqual(JSON.parse(p.updates.find((x) => x.id === root).settings[0].value), [
    "0x0020000000000002",
    "@new",
    "0x0020000000000003",
  ]);
  const move = plan({ action: "move", blockId: b, parentId: root, position: 1 });
  assert.equal(move.updates.length, 1);
  assert.deepEqual(JSON.parse(move.updates[0].settings[0].value), ["0x0020000000000003", "0x0020000000000002"]);
  assert.deepEqual(tree.blocks[0].children, [[a, b]]);
});
test("a move cannot create a cycle, update placement by hand, touch foreign blocks or drop descendants implicitly", () => {
  for (const c of [
    { action: "move", blockId: root, parentId: a },
    { action: "move", blockId: a, parentId: root, position: 7 },
    { action: "remove", blockId: root },
    { action: "remove", blockId: "987" },
    { action: "update", blockId: a, settings: [{ name: stack, value: "[]" }] },
  ])
    assert.throws(() => plan(c));
  assert.deepEqual(plan({ action: "remove", blockId: root, subtree: true }).deletes.toSorted(), [root, a, b].sort());
});
test("partial save and lost replies stay distinguishable and are never replayed", async () => {
  for (const lost of [false, true]) {
    let calls = 0;
    const api = new WshcmApi({
      directPlatformCall: async () => {
        calls++;
        if (lost) throw Error("lost reply");
        return JSON.stringify({ status: "partial", blockId: a, savedIds: [root], deletedIds: [], error: "failed delete" });
      },
    });
    const r = await api.pageTypes.edit({ id, change: { action: "remove", blockId: a } }, tree);
    assert.equal(r.status, lost ? "unknown" : "partial");
    assert.equal(calls, 1);
  }
});

test("root placement uses a gap without rewriting neighboring roots", () => {
  const page = { ...tree, blocks: [block(a, null), { ...block(b, null), weight: 20 }], zones: [{ name: "main", ids: [a, b] }] };
  const result = planPageEdit(page, { action: "insert", templateId, position: 2, zone: "main" });
  assert.equal(result.updates.length, 1);
  assert.equal(result.updates[0].weight, 15);
});
