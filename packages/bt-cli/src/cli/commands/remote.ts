import { readFile } from "node:fs/promises";
import { wshcmSchemas, WshcmApi, WshcmClient, WshcmUploader, type Evaluator } from "@boristype/ws-client";
import { resolvePushConnectionOptions, warnTemporaryRegistration } from "../../core/pushing/config";
import type { PushCommandOptions } from "../../core/pushing/types";

export function createRemoteClient(options: PushCommandOptions, directory = process.cwd()) {
  const { https, ...connection } = resolvePushConnectionOptions(directory, options);
  return new WshcmClient({ overHttps: https, ...connection, onRestartRecommended: warnTemporaryRegistration });
}

export async function withEvaluator<T>(
  options: PushCommandOptions,
  action: (evaluator: Evaluator) => Promise<T>,
  direct?: "directFileCall" | "directSystemReport" | "directObjectRead" | "directPlatformCall",
  directory = process.cwd(),
): Promise<T> {
  const client = createRemoteClient(options, directory);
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
