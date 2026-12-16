import { readFileSync } from "node:fs";
import { z } from "zod";
import { objectIdSchema as id } from "./object-id.js";
import { readPageTree, layouts, type PageTree } from "./page-tree.js";
import { container, vertical } from "./template-links.js";
import { buildScript } from "./load.js";
import type { WshcmEvaluator } from "./types.js";
import { UnauthorizedError, WshcmDispatchError } from "../exceptions.js";

const script = ["page-tree", "page-edit"]
  .map((name) => readFileSync(new URL("../../resources/" + name + ".bs", import.meta.url), "utf8"))
  .join("\n");
const placement = {
  parentId: id.optional(),
  zone: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]{1,128}$/)
    .optional(),
  slot: z.number().int().min(1).max(256).optional(),
  position: z.number().int().min(1).max(256).optional(),
};
const settings = z
  .array(
    z.strictObject({
      name: z
        .string()
        .min(1)
        .max(256)
        .refine((key) => !layouts.has(key)),
      value: z
        .string()
        .refine(
          (v) => v.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(v) && Buffer.byteLength(v) <= 16384,
        ),
    }),
  )
  .min(1)
  .max(64)
  .refine((rows) => new Set(rows.map((r) => r.name)).size === rows.length);
export const pageEditInput = z.strictObject({
  id,
  ifMatch: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  change: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("insert"), templateId: id, ...placement, settings: settings.optional() }),
    z.strictObject({ action: z.literal("move"), blockId: id, ...placement }),
    z.strictObject({ action: z.literal("update"), blockId: id, settings }),
    z.strictObject({ action: z.literal("remove"), blockId: id, subtree: z.boolean().optional() }),
  ]),
});
type Change = z.output<typeof pageEditInput>["change"];
type Update = { id: string; parentId: string | null; zone: string; weight: number; settings: { name: string; value: string }[] };
const hex = (key: string) => (key === "@new" ? key : "0x" + BigInt(key).toString(16).toUpperCase().padStart(16, "0"));

export function planPageEdit(tree: PageTree, change: Change) {
  if (tree.incomplete || tree.issues.length) throw new Error("Resolve page tree issues before editing");
  const blocks = new Map(tree.blocks.map((b) => [b.id, b]));
  const updates = new Map<string, Update>();
  const deletes: string[] = [];
  const lists = new Map<string, string[][]>();
  const blockId = change.action === "insert" ? "@new" : change.blockId;
  const get = (key: string) => {
    const b = blocks.get(key);
    if (!b) throw new Error("Block does not belong to this page: " + key);
    return b;
  };
  function update(key: string) {
    const existing = updates.get(key);
    if (existing) return existing;
    const { parentId, zone, weight } = get(key);
    const item: Update = { id: key, parentId, zone, weight, settings: [] };
    updates.set(key, item);
    return item;
  }
  function children(key: string) {
    if (!lists.has(key))
      lists.set(
        key,
        get(key).children.map((z) => [...z]),
      );
    return lists.get(key)!;
  }
  function subtree(key: string): string[] {
    return [...get(key).children.flat().flatMap(subtree), key];
  }
  if (change.action === "update") update(blockId).settings = change.settings;
  else {
    const branch = change.action === "insert" ? [] : subtree(blockId);
    if (change.action !== "insert") {
      const old = get(blockId);
      if (old.parentId) {
        const zones = children(old.parentId);
        const before = zones.find((ids) => ids.includes(blockId))!;
        before.splice(before.indexOf(blockId), 1);
      }
    }
    if (change.action === "remove") {
      if (branch.length > 1 && !change.subtree) throw new Error("Use subtree=true to delete descendants");
      deletes.push(...branch);
    } else {
      if (!!change.zone === !!change.parentId || (!change.parentId && change.slot !== undefined))
        throw new Error("Choose a root zone or a parentId with optional slot");
      if (change.parentId && branch.includes(change.parentId)) throw new Error("A block cannot contain itself");
      const zone = change.parentId ? get(change.parentId).zone : change.zone!;
      const ids = change.parentId
        ? children(change.parentId)[(change.slot ?? 1) - 1]
        : (tree.zones.find((z) => z.name === zone)?.ids ?? []).filter((key) => key !== blockId);
      if (!ids) throw new Error("Parent has no such slot");
      if (change.parentId && get(change.parentId).layout === container && ids.length) throw new Error("Container is occupied");
      const at = (change.position ?? ids.length + 1) - 1;
      if (at > ids.length) throw new Error("Position exceeds the destination length");
      ids.splice(at, 0, blockId);
      if (change.action === "insert") {
        if (blocks.size >= 256) throw new Error("Page block limit reached");
        updates.set(blockId, {
          id: blockId,
          zone,
          parentId: change.parentId ?? null,
          weight: (at + 1) * 10,
          settings: change.settings ?? [],
        });
      } else {
        if (get(blockId).parentId !== (change.parentId ?? null)) update(blockId).parentId = change.parentId ?? null;
        for (const key of branch) if (get(key).zone !== zone) update(key).zone = zone;
      }
      if (!change.parentId) {
        // Use the available gap before renumbering existing roots.
        const left = at > 0 ? get(ids[at - 1]).weight : undefined;
        const right = at + 1 < ids.length ? get(ids[at + 1]).weight : undefined;
        const weight =
          left === undefined ? (right === undefined ? 10 : right - 10) : right === undefined ? left + 10 : Math.floor((left + right) / 2);
        if (Number.isSafeInteger(weight) && weight !== left && weight !== right) update(blockId).weight = weight;
        else
          ids.forEach((key, i) => {
            if (key !== blockId && get(key).weight === (i + 1) * 10) return;
            update(key).weight = (i + 1) * 10;
          });
      }
    }
  }
  for (const [key, zones] of lists) {
    const b = get(key);
    if (JSON.stringify(zones) === JSON.stringify(b.children)) continue;
    const values = zones.map((z) => z.map(hex));
    const value = b.layout === container ? (zones[0][0] ?? "") : JSON.stringify(b.layout === vertical ? values[0] : values);
    update(key).settings.push({ name: b.layout!, value });
  }
  return {
    mode: "edit_page",
    id: tree.id,
    revision: tree.revision,
    blockId,
    templateId: change.action === "insert" ? change.templateId : null,
    updates: [...updates.values()],
    deletes,
  };
}

const receipt = z.strictObject({
  status: z.enum(["saved", "partial", "unknown", "not_attempted"]),
  blockId: id.nullable(),
  savedIds: z.array(id),
  deletedIds: z.array(id),
  error: z.string(),
});
type Plan = ReturnType<typeof planPageEdit>;
function verify(page: PageTree, plan: Plan, actual: string) {
  if (page.incomplete || page.issues.length || plan.deletes.some((id) => page.blocks.some((b) => b.id === id))) return false;
  for (const u of plan.updates) {
    const block = page.blocks.find((b) => b.id === (u.id === "@new" ? actual : u.id));
    if (
      !block ||
      block.zone !== u.zone ||
      block.parentId !== u.parentId ||
      block.weight !== u.weight ||
      (u.id === "@new" && block.templateId !== plan.templateId)
    )
      return false;
    for (const s of u.settings) {
      const expected = layouts.has(s.name) ? s.value.replace("@new", s.name === container ? actual : hex(actual)) : s.value;
      if (block.settings.find((v) => v.name === s.name)?.value !== expected) return false;
    }
  }
  return true;
}

export async function editPage(evaluator: WshcmEvaluator, input: z.input<typeof pageEditInput>, snapshot?: PageTree) {
  const { id, change, ifMatch } = pageEditInput.parse(input);
  const tree = snapshot ?? (await readPageTree(evaluator, id));
  if (tree.id !== id || (ifMatch && tree.revision !== ifMatch)) throw new Error("Page revision mismatch");
  const plan = planPageEdit(tree, change);
  const request = JSON.stringify(plan);
  if (Buffer.byteLength(request) > 128 * 1024) throw new Error("Page edit exceeds 128 KiB");
  let result: z.output<typeof receipt>;
  try {
    const wire = evaluator.directPlatformCall
      ? await evaluator.directPlatformCall("objects/mutate", plan)
      : await evaluator.eval(buildScript(script + "\nreturn EncodeJson(BtEditPage('${request}'));", { request }));
    if (typeof wire !== "string") throw new Error("Invalid edit response");
    result = receipt.parse(JSON.parse(evaluator.directPlatformCall ? wire : JSON.parse(wire)));
  } catch (error) {
    const rejected = error instanceof UnauthorizedError || (error instanceof WshcmDispatchError && !error.dispatched);
    result = {
      status: rejected ? "not_attempted" : "unknown",
      savedIds: [],
      deletedIds: [],
      error: String(error).slice(0, 1024),
      blockId: null,
    };
  }
  if (result.status !== "saved") return { ...result, verified: false };
  try {
    const fresh = await readPageTree(evaluator, id);
    if (
      !result.blockId ||
      (plan.blockId !== "@new" && result.blockId !== plan.blockId) ||
      JSON.stringify(result.deletedIds) !== JSON.stringify(plan.deletes) ||
      JSON.stringify(result.savedIds) !== JSON.stringify(plan.updates.map((u) => (u.id === "@new" ? result.blockId : u.id))) ||
      !verify(fresh, plan, result.blockId)
    )
      throw new Error("Stored page tree differs from the requested change");
    return { ...result, verified: true, revision: fresh.revision, useFcache: fresh.useFcache };
  } catch (error) {
    return { ...result, verified: false, error: String(error).slice(0, 1024) };
  }
}
