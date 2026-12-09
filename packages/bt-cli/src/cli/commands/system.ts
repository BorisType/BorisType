import { WshcmApi } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { withEvaluator } from "./remote";

export async function systemInfoCommand(options: PushCommandOptions & { report?: boolean; json?: boolean }): Promise<void> {
  const result = await withEvaluator(
    options,
    (evaluator) => new WshcmApi(evaluator).systemInfo({ includeReport: options.report }),
    "directSystemReport",
  );
  if (options.json) {
    console.log(JSON.stringify(result));
    return;
  }
  if (result.report !== undefined) {
    process.stdout.write(result.report);
    return;
  }
  const { summary } = result;
  const rows: [string, string | boolean | null][] = [
    ["HCM", summary.hcmVersion],
    ["OS", summary.osVersion],
    ["Database", summary.database.type],
    ["Database version", summary.database.version],
    ["Unibridge", summary.unibridgeVersion],
    ["Run mode", summary.runMode],
    ["Cluster", summary.cluster],
    ["Full-text index", summary.fullTextIndex],
    ["Personal data", summary.personalData],
  ];
  for (const [label, value] of rows) {
    const display = typeof value === "boolean" ? (value ? "yes" : "no") : (value ?? "unknown");
    console.log(`${label.padEnd(18)}${display}`);
  }
}
