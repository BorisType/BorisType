import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { wshcmSchemas, WshcmApi, WshcmClient, WshcmUploader, type Evaluator } from "@boristype/ws-client";
import { resolvePushConnectionOptions } from "../../core/pushing/config";
import type { PushCommandOptions } from "../../core/pushing/types";

export async function withEvaluator<T>(
  options: PushCommandOptions,
  action: (evaluator: Evaluator) => Promise<T>,
  direct?: "directFileCall" | "directSystemReport" | "directObjectRead" | "directPlatformCall",
): Promise<T> {
  const { https, ...connection } = resolvePushConnectionOptions(process.cwd(), options);
  const client = new WshcmClient({ overHttps: https, ...connection });
  const evaluator = client.createEvaluator();
  if (direct && evaluator[direct]) return action(evaluator);
  await client.initialize();
  try {
    await evaluator.initialize();
    return await action(evaluator);
  } finally {
    if (!(await evaluator.close())) console.error("Temporary evaluator cleanup unconfirmed");
  }
}

export async function uploadCommand(source: string, destination: string, options: PushCommandOptions & { chunkSize?: number }) {
  if (options.chunkSize !== undefined && (!Number.isSafeInteger(options.chunkSize) || options.chunkSize < 1 || options.chunkSize > 4194304))
    throw new Error("chunk-size must be an integer between 1 and 4194304");
  const urls = await withEvaluator(
    options,
    async (evaluator) => {
      const uploader = new WshcmUploader({ evaluator, path: source, destination, chunkSize: options.chunkSize });
      await uploader.prepare();
      try {
        await uploader.upload();
        return await uploader.finish();
      } catch (error) {
        await uploader.cancel().catch(() => {});
        throw error;
      }
    },
    "directFileCall",
  );
  console.log(JSON.stringify(urls));
}

export async function execCommand(file: string, options: PushCommandOptions) {
  const code = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(file));
  const input = wshcmSchemas.execute.parse({ code });
  const result = await withEvaluator(options, (evaluator) => new WshcmApi(evaluator).execute(input));
  console.log(
    JSON.stringify(result, (_, v) =>
      typeof v === "bigint" || (typeof v === "number" && !Number.isFinite(v)) ? String(v) : v === undefined ? null : v,
    ),
  );
  if (!result.ok) process.exitCode = 1;
}

/** One process owns the read tokens for all requests on its stdin. */
export async function filesCommand(options: PushCommandOptions) {
  return withEvaluator(options, processFiles, "directFileCall");
}

async function processFiles(evaluator: Evaluator) {
  const files = new WshcmApi(evaluator).files;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const request = JSON.parse(line);
      const method = request?.method;
      if (typeof method !== "string" || !Object.hasOwn(wshcmSchemas.files, method)) throw new Error("Unknown filesystem method");
      const name = method as keyof typeof wshcmSchemas.files;
      // Each SDK method parses its own input before accessing the server.
      const result = await files[name](request.input);
      console.log(JSON.stringify(result));
    }
  } finally {
    input.close();
  }
}
