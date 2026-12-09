import { readFileSync } from "node:fs";
import type { z } from "zod";
import type { FileMethod, WshcmEvaluator } from "./types.js";
import { buildScript } from "./load.js";
import { fileError, MAX_FILE_JSON_BYTES } from "./file-contract.js";

const template = readFileSync(new URL("../../resources/file-operation.bs", import.meta.url), "utf8");
const searchTemplate = readFileSync(new URL("../../resources/search-files.bs", import.meta.url), "utf8");

/** Apply the same file limits and result schema to direct JSON and evaluator replies. */
export async function callManagedFile<T>(
  evaluator: WshcmEvaluator,
  method: FileMethod,
  path: string,
  options: object,
  schema: z.ZodType<T>,
): Promise<T> {
  const request = JSON.stringify(options);
  if (Buffer.byteLength(request, "utf8") > MAX_FILE_JSON_BYTES) throw new Error("Request JSON exceeds 8 MiB");
  const body = evaluator.directFileCall
    ? await evaluator.directFileCall(method, path, options)
    : await callFileViaEvaluator(evaluator, method, path, options, request);
  const failure = fileError.safeParse(body);
  if (failure.success) {
    const { code, message, editIndex } = failure.data.error;
    throw new Error(`${editIndex === undefined ? "" : `Edit #${editIndex}: `}${code}: ${message}`);
  }
  return schema.parse(body);
}

async function callFileViaEvaluator(evaluator: WshcmEvaluator, method: FileMethod, path: string, options: object, request: string) {
  const destination =
    method === "MoveJson" && "destination" in options && typeof options.destination === "string" ? options.destination : "";
  const wire = await evaluator.eval(buildScript(method === "FindJson" ? searchTemplate : template, { path, request, method, destination }));
  if (typeof wire !== "string") throw new Error("Expected a string file operation carrier from WSHCM");
  if (wire.length > 2 * MAX_FILE_JSON_BYTES + 2) throw new Error("File operation carrier exceeds its limit");
  const json: unknown = JSON.parse(wire);
  if (typeof json !== "string") throw new Error("Expected a string DLL response inside the file operation carrier");
  if (Buffer.byteLength(json, "utf8") > MAX_FILE_JSON_BYTES) throw new Error("Response JSON exceeds 8 MiB");
  return JSON.parse(json) as unknown;
}
