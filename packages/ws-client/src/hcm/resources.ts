import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { buildScript } from "./load.js";
import type { WshcmEvaluator } from "./types.js";

const source = readFileSync(new URL("../../resources/resource-inspect.bs", import.meta.url), "utf8");
export const resourceInput = z.strictObject({
  url: z
    .string()
    .max(2048)
    .regex(/^x-local:\/\/[A-Za-z0-9_-]+\/[^\x00-\x1f\x7f\\?#:]+$/)
    .refine(
      (url) =>
        url.isWellFormed() &&
        url
          .slice(10)
          .split("/")
          .every((p) => p && !/[. ]$/.test(p) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(p)),
      "Expected an exact local resource URL with a file name",
    ),
  includeContent: z.boolean().default(false).describe("Include unredacted logical bytes as UTF-8 or base64"),
});
const side = z.union([
  z.strictObject({ status: z.enum(["missing", "too_large", "unreadable"]) }),
  z.strictObject({ status: z.literal("ok"), data: z.string().max(349528) }),
]);
const response = z.strictObject({ node: z.string().min(1).max(256), logical: side, physical: side });
function describe(value: z.output<typeof side>, includeContent: boolean) {
  if (value.status !== "ok") return value;
  const bytes = Buffer.from(value.data, "base64");
  if (bytes.length > 262144 || bytes.toString("base64") !== value.data) throw new Error("Invalid resource data");
  const metadata = { status: value.status, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (!includeContent) return metadata;
  const text = bytes.toString("utf8");
  return !text.includes("\0") && Buffer.from(text).equals(bytes)
    ? { ...metadata, encoding: "utf8" as const, content: text }
    : { ...metadata, encoding: "base64" as const, content: value.data };
}

export async function inspectResource(e: WshcmEvaluator, input: z.input<typeof resourceInput>) {
  const { url, includeContent } = resourceInput.parse(input);
  const wire = e.directPlatformCall
    ? await e.directPlatformCall("resources/inspect", { url })
    : await e.eval(buildScript(source + "\nreturn BtInspectResource('${url}');", { url }));
  if (typeof wire !== "string") throw new Error("Invalid resource response");
  const { node, logical, physical } = response.parse(JSON.parse(wire));
  return {
    url,
    node,
    mayPopulateStorage: true as const,
    logical: describe(logical, includeContent),
    physical: describe(physical, false),
    sameBytes: logical.status === "ok" && physical.status === "ok" ? logical.data === physical.data : null,
  };
}
export type ResourceInspection = Awaited<ReturnType<typeof inspectResource>>;
