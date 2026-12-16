import { readFileSync } from "node:fs";
import { z } from "zod";
import { objectIdSchema as id } from "./object-id.js";
import { buildScript } from "./load.js";
import { templateZones, vertical, horizontal, tabs, container } from "./template-links.js";
import { findCycles } from "./object-links.js";
import type { WshcmEvaluator } from "./types.js";

const script = readFileSync(new URL("../../resources/page-tree.bs", import.meta.url), "utf8");
const settings = z.array(z.strictObject({ name: z.string(), value: z.string(), type: z.string() })).max(512);
const response = z.strictObject({
  id,
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  code: z.string().min(1),
  name: z.string(),
  useFcache: z.boolean(),
  blocks: z
    .array(
      z.strictObject({
        id,
        code: z.string(),
        parentId: id.nullable(),
        templateId: id.nullable(),
        zone: z.string(),
        weight: z.number().int(),
        enabled: z.boolean(),
        siteId: id.nullable(),
        designId: id.nullable(),
        settings,
      }),
    )
    .max(256),
  templates: z.array(z.strictObject({ id, code: z.string(), name: z.string(), enabled: z.boolean(), defaults: settings })).max(256),
  unreadableIds: z.array(id).max(514),
  limited: z.boolean(),
  bytes: z.number().optional(),
});
export const layouts = new Set([vertical, horizontal, tabs, container]);

export type PageTree = Awaited<ReturnType<typeof readPageTree>>;
export async function readPageTree(evaluator: WshcmEvaluator, key: string) {
  const wire = evaluator.directObjectRead
    ? await evaluator.directObjectRead("page_tree", { id: key })
    : await evaluator.eval(
        buildScript(script + "\nreturn EncodeJson(BtPageTree('${request}'));", { request: JSON.stringify({ id: key }) }),
      );
  if (typeof wire !== "string") throw new Error("Invalid page tree response");
  const text = evaluator.directObjectRead ? wire : JSON.parse(wire);
  if (typeof text !== "string" || Buffer.byteLength(text) > 512 * 1024) throw new Error("Page tree exceeds 512 KiB");
  const page = response.parse(JSON.parse(text));
  if (page.id !== key || new Set(page.blocks.map((b) => b.id)).size !== page.blocks.length)
    throw new Error("Unexpected page or duplicate blocks");
  const templates = new Map(page.templates.map((t) => [t.id, t]));
  const issues: { kind: string; id: string; relatedId?: string; path?: string[] }[] = [];
  let positions = 0;
  const blocks = page.blocks.map((block) => {
    const shared = block.templateId && templates.get(block.templateId);
    if (!shared) issues.push({ kind: "missing_template", id: block.id, relatedId: block.templateId ?? undefined });
    // The editor overlays local wvars by name on the shared template.
    const vars = new Map((shared ? shared.defaults : []).map((v) => [v.name, v.value]));
    for (const v of block.settings) if (layouts.has(v.name)) vars.set(v.name, v.value);
    const layout = vars.keys().next().value ?? null;
    const children = layout ? templateZones(layout, vars.get(layout)!) : [];
    positions += (children?.length ?? 0) + (children?.flat().length ?? 0);
    if (positions > 1024) {
      page.limited = true;
      return { ...block, layout, children: [] };
    }
    if (!children || vars.size > 1) issues.push({ kind: "invalid_layout", id: block.id });
    return { ...block, layout, children: children ?? [] };
  });
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const zones = new Map<string, string[]>();
  const edges: { sourceId: string; targetId: string }[] = [];
  const parents: typeof edges = [];
  const placed = new Set<string>();
  for (const b of blocks) {
    if (!b.parentId) {
      if (!b.zone) issues.push({ kind: "missing_zone", id: b.id });
      if (!zones.has(b.zone)) zones.set(b.zone, []);
      zones.get(b.zone)!.push(b.id);
    } else {
      parents.push({ sourceId: b.id, targetId: b.parentId });
      const parent = byId.get(b.parentId);
      if (!parent) issues.push({ kind: "missing_parent", id: b.id, relatedId: b.parentId });
      else if (!parent.children.some((list) => list.includes(b.id))) issues.push({ kind: "not_in_zone", id: b.id, relatedId: b.parentId });
    }
    for (const childId of b.children.flat()) {
      const child = byId.get(childId);
      const problem = (kind: string) => issues.push({ kind, id: b.id, relatedId: childId });
      if (placed.has(childId)) problem("duplicate");
      placed.add(childId);
      if (!child) {
        problem("missing_child");
        continue;
      }
      if (child.parentId !== b.id) problem("parent_mismatch");
      if (child.zone !== b.zone) problem("zone_mismatch");
      edges.push({ sourceId: b.id, targetId: childId });
    }
  }
  for (const path of findCycles(edges)) issues.push({ kind: "cycle", id: path[0], path });
  for (const path of findCycles(parents)) issues.push({ kind: "parent_cycle", id: path[0], path });
  const reached = new Set<string>();
  function walk(key: string) {
    if (reached.has(key)) return;
    reached.add(key);
    byId.get(key)?.children.forEach((zone) => zone.forEach(walk));
  }
  for (const roots of zones.values()) {
    roots.sort((a, b) => byId.get(a)!.weight - byId.get(b)!.weight);
    roots.forEach(walk);
  }
  for (const b of blocks) if (!reached.has(b.id)) issues.push({ kind: "unreachable", id: b.id });
  return {
    id: key,
    revision: page.revision,
    code: page.code,
    name: page.name,
    useFcache: page.useFcache,
    zones: Array.from(zones, ([name, ids]) => ({ name, ids })),
    blocks,
    templates: page.templates,
    issues,
    unreadableIds: page.unreadableIds,
    limited: page.limited,
    incomplete: page.limited || !!page.unreadableIds.length,
  };
}
