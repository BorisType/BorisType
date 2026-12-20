import { z } from "zod";
import { WshcmDispatchError } from "../../exceptions.js";
import type { WshcmEvaluator } from "../types.js";
import { WshcmPackageError } from "./contracts.js";
const max = 40 * 1024 * 1024;
const envelope = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), body: z.unknown() }),
  z.strictObject({
    ok: z.literal(false),
    code: z.string().max(100),
    message: z.string().max(2000),
    phase: z.string().max(32),
    status: z.enum(["not_attempted", "unknown", "failed"]),
  }),
]);
/** Invoke the evaluator once. A malformed carrier after dispatch is an unknown outcome. */
export async function packageNative<T>(evaluator: WshcmEvaluator, request: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  const operationId = typeof request.operationId === "string" ? request.operationId : undefined;
  const json = JSON.stringify(request);
  if (Buffer.byteLength(json) > max)
    throw new WshcmPackageError({ code: "InputLimit", message: "Native request exceeds bound", phase: "input", status: "not_attempted" });
  try {
    const text = await evaluator.directPlatformCall("packages", request);
    if (typeof text !== "string" || Buffer.byteLength(text) > max) throw new Error("Invalid native envelope size");
    const result = envelope.parse(JSON.parse(text));
    if (!result.ok) throw new WshcmPackageError({ ...result, ...(operationId ? { operationId } : {}) });
    return schema.parse(result.body);
  } catch (error) {
    if (error instanceof WshcmPackageError) throw error;
    // Direct calls report whether this step was dispatched. A status lookup concerns an earlier operation.
    const tracksDispatch = request.operation !== "status";
    throw new WshcmPackageError(
      {
        code: "TransportError",
        message: String(error).slice(0, 2000),
        phase: "transport",
        status: tracksDispatch && error instanceof WshcmDispatchError && !error.dispatched ? "not_attempted" : "unknown",
        ...(operationId ? { operationId } : {}),
      },
      { cause: error },
    );
  }
}
