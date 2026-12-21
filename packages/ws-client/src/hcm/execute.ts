import type { z } from "zod";
import { UnauthorizedError, WshcmDispatchError } from "../exceptions.js";
import type { WshcmValue, WshcmRequestOptions } from "../types.js";
import { carrierRecord, decodeCarrierString, projectionDecoder } from "../value-projection.js";
import { wshcmSchemas } from "./schemas.js";
import type { WshcmEvaluator } from "./types.js";

export type ExecutionResult = { ok: true; value: WshcmValue } | { ok: false; error: { phase: "execution" | "result"; message: string } };

export interface ExecutionErrorDetails {
  phase: "transport" | "response";
  executionStatus: "unknown" | "not_started";
  error: { code: "TransportError" | "InvalidResponse"; message: string };
}

/** No server acknowledgement is available; this error never implies cancellation/rollback. */
export class WshcmExecutionError extends Error {
  readonly details: ExecutionErrorDetails;
  constructor(phase: ExecutionErrorDetails["phase"], cause: unknown) {
    const message = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000).toWellFormed();
    const unstarted =
      phase === "transport" && (cause instanceof UnauthorizedError || (cause instanceof WshcmDispatchError && !cause.dispatched));
    super(`Execution ${unstarted ? "not started" : "outcome unknown"} (${phase}): ${message}`, { cause });
    this.name = "WshcmExecutionError";
    this.details = {
      phase,
      executionStatus: unstarted ? "not_started" : "unknown",
      error: { code: phase === "transport" ? "TransportError" : "InvalidResponse", message },
    };
  }
}

/** Execute once in the server account context, without a file DLL or automatic retry. */
export async function executeBorisScript(evaluator: WshcmEvaluator, input: z.input<typeof wshcmSchemas.execute>): Promise<ExecutionResult> {
  const { code } = wshcmSchemas.execute.parse(input);
  return executeSource(evaluator, code);
}

export async function executeSource(
  evaluator: Pick<WshcmEvaluator, "directPlatformCall">,
  code: string,
  options?: WshcmRequestOptions,
): Promise<ExecutionResult> {
  let wire;
  try {
    if (!evaluator.directPlatformCall) throw new WshcmDispatchError("Execution requires Kestrel", false);
    wire = await evaluator.directPlatformCall("execute", { code }, options);
  } catch (cause) {
    throw new WshcmExecutionError("transport", cause);
  }
  try {
    if (typeof wire !== "string" || Buffer.byteLength(wire) > 512 * 1024) throw new Error("Invalid execution response size");
    const response: unknown = JSON.parse(wire);
    if (carrierRecord(response, ["ok", "error"]) && response.ok === false) {
      const { error } = response;
      if (!carrierRecord(error, ["phase", "message"]) || (error.phase !== "execution" && error.phase !== "result"))
        throw new Error("Invalid native execution error");
      const message = decodeCarrierString(error.message);
      if ([...message].length > 2000) throw new Error("Execution error message exceeds 2000 characters");
      return { ok: false, error: { phase: error.phase, message } };
    }
    if (!carrierRecord(response, ["ok", "value"]) || response.ok !== true) throw new Error("Invalid execution response envelope");
    const result: ExecutionResult = { ok: true, value: projectionDecoder()(response.value, 0) };
    // Conservative bound independent of the caller's integer/undefined JSON policy.
    const bounded = JSON.stringify(result, (_, value: unknown) =>
      typeof value === "bigint"
        ? String(value)
        : value === undefined
          ? null
          : typeof value === "number" && !Number.isFinite(value)
            ? String(value)
            : value,
    );
    if (Buffer.byteLength(bounded, "utf8") > 262144) throw new Error("Execution response exceeds 256 KiB UTF-8");
    return result;
  } catch (cause) {
    throw new WshcmExecutionError("response", cause);
  }
}
