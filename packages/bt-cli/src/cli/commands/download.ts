import { WshcmDownloader } from "@boristype/ws-client";
import { withEvaluator } from "./remote";
import type { PushCommandOptions } from "../../core/pushing/types";

export async function downloadCommand(
  path: string,
  destination: string,
  options: PushCommandOptions & { chunkSize?: number },
): Promise<void> {
  const result = await withEvaluator(
    options,
    (evaluator) => new WshcmDownloader({ evaluator, path, destination, chunkSize: options.chunkSize }).download(),
    "directFileCall",
  );
  console.log(JSON.stringify(result));
}
