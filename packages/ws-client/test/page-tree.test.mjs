import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";
const id = "6873392342463553796",
  root = "6873406027261356741",
  a = "6877640555696581195",
  b = "6873406713354529895",
  cid = "6707512945781250632";
const key = "macro_stack_vertical.__service__zones";
function block(id, parentId, weight, order) {
  return {
    id,
    parentId,
    weight,
    zone: "main",
    code: "",
    templateId: cid,
    enabled: true,
    siteId: null,
    designId: null,
    settings: order ? [{ name: key, value: JSON.stringify(order), type: "string" }] : [],
  };
}
async function read(blocks, templates = [{ id: cid, code: "macro_stack_vertical", name: "stack", enabled: true, defaults: [] }]) {
  const api = new WshcmApi({
    directObjectRead: async (op, input) => {
      assert.equal(op, "page_tree");
      assert.equal(input.id, id);
      return JSON.stringify({
        id,
        revision: "b".repeat(64),
        code: "home",
        name: "Home",
        useFcache: true,
        blocks,
        templates,
        unreadableIds: [],
        limited: false,
      });
    },
  });
  return api.pageTypes.tree({ id });
}
test("roots are weighted and zones keep explicit order even with a different child weight", async () => {
  const tree = await read([block(root, null, 1, [b, a]), block(a, root, 1), block(b, root, 2)]);
  assert.deepEqual(tree.zones, [{ name: "main", ids: [root] }]);
  assert.deepEqual(tree.blocks[0].children, [[b, a]]);
  assert.deepEqual(tree.issues, []);
});
test("distinguishes lost, repeated, broken, mismatched and cyclic relationships", async () => {
  const tree = await read([block(root, null, 1, [a, a, "777"]), block(a, b, 2, [root]), block(b, root, 3)], []);
  for (const kind of ["duplicate", "missing_child", "parent_mismatch", "not_in_zone", "cycle", "missing_template", "unreachable"])
    assert.ok(
      tree.issues.some((x) => x.kind === kind),
      kind,
    );
});
test("a dangling parent, invalid JSON and a parent cycle are diagnosable without recursion", async () => {
  const first = block(root, "456", 2, []);
  first.settings[0].value = "not json";
  const tree = await read([first, block(a, b, 1), block(b, a, 2)]);
  for (const kind of ["missing_parent", "invalid_layout", "parent_cycle"])
    assert.ok(
      tree.issues.some((x) => x.kind === kind),
      kind,
    );
});
