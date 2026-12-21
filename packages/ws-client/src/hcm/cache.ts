import { z } from "zod";
import { objectIdSchema as id } from "./object-id.js";
import type { WshcmEvaluator } from "./types.js";
import { UnauthorizedError, WshcmDispatchError } from "../exceptions.js";

export const cacheSchemas = {
  page: z.strictObject({ id, evict: id.optional().describe("Only evict the mismatching memory entry for this exact cacheId") }),
  document: z.strictObject({
    id,
    refresh: z.boolean().default(false).describe("Replace an existing mismatching cached document from storage"),
  }),
};
const memory = z.enum(["missing", "same", "different"]);
const base = { node: z.string().min(1).max(256), id };
const failure = z.strictObject({ ...base, status: z.enum(["not_attempted", "unknown"]), error: z.string().min(1).max(512) });
const page = z.strictObject({
  ...base,
  status: z.enum(["inspected", "unchanged", "evicted"]),
  code: z.string().min(1),
  useFcache: z.boolean(),
  entries: z.array(z.strictObject({ cacheId: id, siteId: id, locale: z.string().min(1).max(64), memory })).max(32),
});
const document = z.strictObject({ ...base, status: z.enum(["inspected", "unchanged", "refreshed"]), type: z.string().min(1), memory });

export class WshcmCache {
  constructor(private readonly e: Pick<WshcmEvaluator, "directPlatformCall">) {}
  private async invoke(input: object) {
    if (!this.e.directPlatformCall) throw new WshcmDispatchError("WshcmApi.cache requires Kestrel. Select transport: 'kestrel'.", false);
    const wire = await this.e.directPlatformCall("cache", input);
    if (typeof wire !== "string" || wire.length > 65536) throw new Error("Invalid cache response");
    return JSON.parse(wire) as unknown;
  }

  private async request<T extends { id: string; status: string }>(id: string, action: boolean, input: object, validate: (v: unknown) => T) {
    try {
      const raw = await this.invoke(input);
      const result = failure.safeParse(raw).data ?? validate(raw);
      if (result.id !== id) throw new Error("Cache ID mismatch");
      if (!("error" in result)) {
        const inspected = result.status === "inspected";
        if (inspected !== !action) throw new Error("Cache response mismatch");
      }
      return result;
    } catch (err) {
      if (!action) throw err;
      const rejected = err instanceof UnauthorizedError || (err instanceof WshcmDispatchError && !err.dispatched);
      return { id, node: null, status: rejected ? ("not_attempted" as const) : ("unknown" as const), error: String(err).slice(0, 512) };
    }
  }

  async page(input: z.input<typeof cacheSchemas.page>) {
    const { id, evict = "" } = cacheSchemas.page.parse(input);
    const result = await this.request(id, !!evict, { kind: "page", id, evict }, (raw) => {
      const value = page.parse(raw);
      if (evict) {
        const entries = value.entries.filter((row) => row.cacheId === evict);
        if (entries.length !== 1 || entries[0].memory === "different" || (value.status === "evicted" && entries[0].memory !== "missing"))
          throw new Error("Unconfirmed cache eviction");
      }
      const path = value.useFcache && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(value.code) ? "/_wt/" + value.code : undefined;
      return { ...value, ordinaryPath: path, refreshPath: path ? path + "?fcache=1" : undefined };
    });
    return { ...result, zone: "main" as const };
  }

  async document(input: z.input<typeof cacheSchemas.document>) {
    const { id, refresh } = cacheSchemas.document.parse(input);
    return this.request(id, refresh, { kind: "document", id, refresh }, (raw) => {
      const value = document.parse(raw);
      if (refresh && (value.memory === "different" || (value.status === "refreshed" && value.memory !== "same")))
        throw new Error("Unconfirmed document refresh");
      return value;
    });
  }
}
