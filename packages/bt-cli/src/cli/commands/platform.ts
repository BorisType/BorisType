import { readFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { WshcmApi } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { withEvaluator } from "./remote";

export function withPlatformApi<T>(
  options: PushCommandOptions,
  action: (api: WshcmApi) => Promise<T>,
  mode: "direct" | "files" | "rpc" = "rpc",
): Promise<T> {
  return withEvaluator(
    options,
    (evaluator) => {
      // Keep a mutation and its validation reads on the same authenticated RPC path.
      const transport = mode === "rpc" ? { moduleUrl: evaluator.moduleUrl, eval: (code: string) => evaluator.eval(code) } : evaluator;
      return action(new WshcmApi(transport, {}, { projectDirectory: process.cwd() }));
    },
    mode === "direct" ? "directObjectRead" : mode === "files" ? "directFileCall" : "rpc",
  );
}

export function jsonOutput(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    typeof item === "bigint" || (typeof item === "number" && !Number.isFinite(item)) ? String(item) : item === undefined ? null : item,
  );
}

export async function readUtf8(path: string): Promise<string> {
  const bytes = path === "-" ? await buffer(process.stdin) : await readFile(path);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export async function readJsonOption(value: string, flag: string): Promise<unknown> {
  const source = value === "-" ? await readUtf8("-") : value;
  try {
    return JSON.parse(source);
  } catch {
    throw new Error(`Expected valid JSON for ${flag}`);
  }
}
