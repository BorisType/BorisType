import { readFileSync } from "node:fs";
import { z } from "zod";
import { templateData, templateZones, vertical, container } from "./template-links.js";
import { buildScript } from "./load.js";
import { objectIdSchema as id } from "./object-id.js";
import type { WshcmEvaluator } from "./types.js";

const script = readFileSync(new URL("../../resources/object-links.bs", import.meta.url), "utf8");
const maxOffset = 1_000_000;
const sources = z
  .array(id)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, "Expected distinct source IDs");
const catalog = z
  .string()
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
export const referenceInput = z.strictObject({
  id,
  depth: z.number().int().min(1).max(5).default(1),
  maxObjects: z.number().int().min(1).max(50).default(25),
});
export const usageInput = z
  .strictObject({
    id,
    sourceIds: sources.optional(),
    catalog: catalog.optional(),
    offset: z.number().int().min(0).max(maxOffset).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .refine(
    (input) =>
      input.catalog ? input.sourceIds === undefined : !!input.sourceIds?.length && input.offset === undefined && input.limit === undefined,
    "Use either sourceIds or a catalog with optional offset/limit",
  );

const response = z.strictObject({
  sourceIds: sources,
  unreadableIds: sources,
  fields: z.number().int().min(0).max(20000),
  bytes: z.number().int().nonnegative(),
  limited: z.boolean(),
  more: z.boolean(),
  ambiguousPages: z.number().int().min(0).max(50).default(0),
  templates: z.array(templateData).max(50).default([]),
  links: z
    .array(
      z.strictObject({
        sourceId: id,
        sourceType: z.string().min(1),
        field: z.string().min(1),
        targetId: id,
        catalog: z.string(),
        basis: z.enum(["xmd", "member"]),
      }),
    )
    .max(256),
});

type Link = Omit<z.output<typeof response>["links"][number], "basis"> & { basis: "xmd" | "mode" | "wvar" | "member" };
export type ObjectLinksResult = Awaited<ReturnType<typeof objectLinks>>;

export async function objectLinks(
  evaluator: WshcmEvaluator,
  input: Omit<z.output<typeof usageInput>, "id"> & { id?: string; includePageMembers?: boolean },
) {
  const { catalog: sourceCatalog = "", offset = 0, limit = 25, sourceIds = [] } = input;
  const targetId = input.id ?? "";
  const request = {
    sourceIds,
    catalog: sourceCatalog,
    offset,
    limit,
    targetId,
    ...(input.includePageMembers ? { includePageMembers: true } : {}),
  };
  const wire = evaluator.directObjectRead
    ? await evaluator.directObjectRead("object_links", request)
    : await evaluator.eval(buildScript(script + "\nreturn EncodeJson(BtObjectLinks('${request}'));", { request: JSON.stringify(request) }));
  if (typeof wire !== "string" || wire.length > 1600000) throw new Error("Invalid object links response");
  const json = evaluator.directObjectRead ? wire : JSON.parse(wire);
  if (typeof json !== "string" || Buffer.byteLength(json) > 262144) throw new Error("Invalid object links response size");
  const page = response.parse(JSON.parse(json));
  const ids = page.sourceIds;
  if (
    (sourceCatalog ? ids.length > limit : ids.length !== sourceIds.length || ids.some((key, i) => key !== sourceIds[i])) ||
    page.links.some(
      (l) => !ids.includes(l.sourceId) || (l.basis === "member" && !input.includePageMembers) || (targetId && l.targetId !== targetId),
    ) ||
    page.unreadableIds.some((key) => !ids.includes(key))
  )
    throw new Error("Object links response outside the requested scope");
  const links: Link[] = page.links.filter((link) => catalog.safeParse(link.catalog).success);
  let skipped = page.links.length - links.length + page.ambiguousPages;
  const textMatches: Array<Pick<Link, "sourceId" | "sourceType" | "field">> = [];
  for (const { sourceId, sourceType, modeId, values, matches } of page.templates) {
    if (!ids.includes(sourceId)) throw new Error("Template outside the requested scope");
    const add = (field: string, id: string, basis: "mode" | "wvar") => {
      if (targetId && targetId !== id) return;
      if (links.length >= 256) {
        page.limited = true;
        return;
      }
      links.push({ sourceId, sourceType, field, targetId: id, catalog: basis === "mode" ? "web_modes" : "override_web_templates", basis });
    };
    if (modeId) add("mode", modeId, "mode");
    if (modeId === null) skipped++;
    for (const { name, value } of values) {
      const zones = templateZones(name, value);
      if (!zones) {
        skipped++;
        continue;
      }
      zones.forEach((zone, i) =>
        zone.forEach((key, j) => {
          const index = name === container ? "" : name === vertical ? `[${j + 1}]` : `[${i + 1}][${j + 1}]`;
          add("wvars/" + name + index, key, "wvar");
        }),
      );
    }
    for (const key of matches) {
      if (textMatches.length === 256) {
        page.limited = true;
        break;
      }
      textMatches.push({ sourceId, sourceType, field: "wvars/" + key });
    }
  }
  const endOfRange = page.more && offset + limit > maxOffset;
  return {
    scope: { sourceIds: ids, ...(sourceCatalog ? { catalog: sourceCatalog, offset, limit } : {}), fields: page.fields },
    links,
    textMatches,
    cycles: [] as string[][],
    unreadableIds: page.unreadableIds,
    skipped,
    limited: page.limited || endOfRange,
    incomplete: page.limited || page.more || offset > 0 || page.unreadableIds.length > 0 || skipped > 0,
    nextOffset: page.more && !endOfRange ? offset + limit : null,
  };
}

/** Report back edges with their path. A shared child alone is not a cycle. */
export function findCycles(links: Pick<Link, "sourceId" | "targetId">[]) {
  const children = new Map<string, Set<string>>();
  for (const { sourceId, targetId } of links) {
    if (!children.has(sourceId)) children.set(sourceId, new Set());
    children.get(sourceId)!.add(targetId);
  }
  const seen = new Set<string>();
  const path: string[] = [];
  const cycles: string[][] = [];
  function visit(key: string) {
    const pos = path.indexOf(key);
    if (pos >= 0) {
      cycles.push([...path.slice(pos), key]);
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    path.push(key);
    for (const child of children.get(key) ?? []) visit(child);
    path.pop();
  }
  for (const key of children.keys()) visit(key);
  return cycles;
}

export async function walkReferences(evaluator: WshcmEvaluator, { id, depth, maxObjects }: z.output<typeof referenceInput>) {
  const result = await objectLinks(evaluator, { sourceIds: [id] });
  const visited = new Set([id]);
  let frontier = result.links;
  for (let level = 1; level < depth && !result.limited; level++) {
    const sourceIds = Array.from(new Set(frontier.map((l) => l.targetId).filter((key) => !visited.has(key))));
    if (!sourceIds.length) break;
    const remaining = maxObjects - visited.size;
    if (sourceIds.length > remaining) {
      result.incomplete = result.limited = true;
      sourceIds.length = remaining;
    }
    if (!sourceIds.length) break;
    const batch = await objectLinks(evaluator, { sourceIds });
    sourceIds.forEach((key) => visited.add(key));
    result.scope.sourceIds.push(...sourceIds);
    result.scope.fields += batch.scope.fields;
    result.unreadableIds.push(...batch.unreadableIds);
    result.skipped += batch.skipped;
    result.limited ||= batch.limited || result.links.length + batch.links.length > 256;
    result.incomplete ||= result.limited || batch.incomplete;
    frontier = batch.links;
    result.links.push(...frontier.slice(0, 256 - result.links.length));
  }
  result.cycles = findCycles(result.links);
  return { ...result, scope: { ...result.scope, depth, maxObjects } };
}
