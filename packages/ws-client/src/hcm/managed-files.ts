import type { z } from "zod";
import type { FileMethod, WshcmEvaluator } from "./types.js";
import { fileError, MAX_FILE_JSON_BYTES } from "./file-contract.js";

/** Enforce file limits and validate the Kestrel response before issuing a read grant. */
export async function callManagedFile<T>(
  evaluator: Pick<WshcmEvaluator, "directFileCall">,
  method: FileMethod,
  path: string,
  options: object,
  schema: z.ZodType<T>,
): Promise<T> {
  const request = JSON.stringify(options);
  if (Buffer.byteLength(request, "utf8") > MAX_FILE_JSON_BYTES) throw new Error("Request JSON exceeds 8 MiB");
  if (!evaluator.directFileCall) throw new Error("WshcmApi.files requires Kestrel. Select transport: 'kestrel'.");
  const body = await evaluator.directFileCall(method, path, options);
  const failure = fileError.safeParse(body);
  if (failure.success) {
    const { code, message, editIndex } = failure.data.error;
    throw new Error(`${editIndex === undefined ? "" : `Edit #${editIndex}: `}${code}: ${message}`);
  }
  return schema.parse(body);
}
