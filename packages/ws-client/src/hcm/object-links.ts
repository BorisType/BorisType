import { readFileSync } from "node:fs";
import { z } from "zod";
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
export const referenceInput = z.strictObject({ id });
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
  links: z
    .array(
      z.strictObject({
        sourceId: id,
        sourceType: z.string().min(1),
        field: z.string().min(1),
        targetId: id,
        catalog: z.string(),
        basis: z.literal("xmd"),
      }),
    )
    .max(256),
});

export type ObjectLinksResult = Awaited<ReturnType<typeof objectLinks>>;

export async function objectLinks(evaluator: WshcmEvaluator, input: Omit<z.output<typeof usageInput>, "id"> & { id?: string }) {
  const { catalog: sourceCatalog = "", offset = 0, limit = 25, sourceIds = [] } = input;
  const targetId = input.id ?? "";
  const request = { sourceIds, catalog: sourceCatalog, offset, limit, targetId };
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
    page.links.some((l) => !ids.includes(l.sourceId) || (targetId && l.targetId !== targetId)) ||
    page.unreadableIds.some((key) => !ids.includes(key))
  )
    throw new Error("Object links response outside the requested scope");
  const links = page.links.filter((link) => catalog.safeParse(link.catalog).success);
  const skipped = page.links.length - links.length;
  const endOfRange = page.more && offset + limit > maxOffset;
  return {
    scope: { sourceIds: ids, ...(sourceCatalog ? { catalog: sourceCatalog, offset, limit } : {}), fields: page.fields },
    links,
    unreadableIds: page.unreadableIds,
    skipped,
    limited: page.limited || endOfRange,
    incomplete: page.limited || page.more || offset > 0 || page.unreadableIds.length > 0 || skipped > 0,
    nextOffset: page.more && !endOfRange ? offset + limit : null,
  };
}
