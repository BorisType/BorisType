import { z } from "zod";
import { transportKey } from "./kestrel.js";

const count = z.int().nonnegative();
const queue = z.object({
  active: count,
  waiting: count,
  activeLimit: count,
  waitLimit: count,
  waitTimeoutMs: count,
  longestWaitMs: count,
  completed: count,
  rejected: count,
  timedOut: count,
  cancelled: count,
});
export const diagnostics = z.object({
  transportId: transportKey,
  buildId: z.string(),
  warmup: z.enum(["cold", "ready", "failed"]),
  failedLibrary: z.string().nullable(),
  metrics: z.object({
    uptimeMs: count,
    registration: z.enum(["hot", "startup"]),
    generations: z.array(
      z.object({
        generation: transportKey,
        state: z.enum(["disabled", "pending", "failed", "idle", "incompatible", "loaded"]),
        marked: z.boolean(),
        lastUsed: z.iso.datetime({ offset: true }).nullable(),
        active: count,
        canPrune: z.boolean(),
      }),
    ),
    requests: z.object({
      active: count,
      completed: count,
      httpErrors: count,
      rejected: count,
      activeBodyBytes: count,
      requestLimit: count,
      byteLimit: count,
      maxMs: count,
      averageMs: count,
    }),
    queues: z.object({ files: queue, objects: queue, cache: queue, "custom-fields": queue, packages: queue }),
    uploads: z.object({ active: count, limit: count }),
  }),
});
export const generationCall = z.strictObject({
  action: z.enum(["disable", "enable", "prune"]),
  generation: transportKey,
  apply: z.boolean(),
  buildId: z.string(),
});
export const generationReceipt = z.object({
  transportId: transportKey,
  buildId: z.string(),
  result: generationCall
    .pick({ action: true, generation: true })
    .extend({ applied: z.boolean(), changed: z.boolean(), restartRequired: z.boolean(), error: z.string().nullable() }),
});
export type GenerationAction = z.infer<typeof generationCall>["action"];
export type GenerationResult = z.infer<typeof generationReceipt>["result"];
export type TransportDiagnostics = z.infer<typeof diagnostics>;
