import { z } from "zod";
import { objectIdSchema } from "./object-id.js";

export const templateData = z.strictObject({
  sourceId: objectIdSchema,
  sourceType: z.enum(["override_web_template", "custom_web_template"]),
  modeId: z.union([objectIdSchema, z.literal(""), z.null()]),
  values: z.array(z.strictObject({ name: z.string(), value: z.string() })),
  matches: z.array(z.string()),
});

export function templateId(raw: unknown) {
  if (typeof raw === "number" && Number.isSafeInteger(raw)) raw = String(raw);
  if (typeof raw !== "string" || !/^(?:[0-9]{1,20}|0x[0-9a-f]{1,16})$/i.test(raw)) return;
  return objectIdSchema.safeParse(BigInt(raw).toString()).data;
}

export const vertical = "macro_stack_vertical.__service__zones";
export const horizontal = "macro_stack_horizontal.__service__zones";
export const tabs = "macro_tabs.__service__zones";
export const container = "block_container.owt_id";

/** Column and tab layouts contain one ordered list per zone. A vertical stack contains a single list. */
export function templateZones(name: string, value: string): string[][] | undefined {
  if (name === container) {
    if (value === "0" || !value) return [[]];
    const id = templateId(value);
    return id ? [[id]] : undefined;
  }
  if (![vertical, horizontal, tabs].includes(name)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value, (_key, v: unknown, context?: { source?: string }) => (typeof v === "number" ? (context?.source ?? v) : v));
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  const zones = name === vertical ? [parsed] : parsed;
  const result: string[][] = [];
  for (const zone of zones) {
    if (!Array.isArray(zone)) return;
    const ids: string[] = [];
    for (const raw of zone) {
      const id = templateId(raw);
      if (!id) return;
      ids.push(id);
    }
    result.push(ids);
  }
  return result;
}
