import { readFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { WshcmApi } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { createRemoteClient, withEvaluator } from "./remote";

/** Resolve CLI and project settings without starting a SOAP evaluator for Kestrel-only commands. */
export function kestrelApi(options: PushCommandOptions, command: "files" | "cache" | "resources"): WshcmApi {
  const evaluator = createRemoteClient(options).createEvaluator();
  const supported = command === "files" ? evaluator.directFileCall : evaluator.directPlatformCall;
  if (!supported)
    throw new Error(`btc ${command} requires Kestrel. Use --transport kestrel or set transport=kestrel in btconfig.properties.`);
  return new WshcmApi(evaluator);
}

export function withPlatformApi<T>(
  options: PushCommandOptions,
  action: (api: WshcmApi) => Promise<T>,
  mode: "direct" | "files" | "platform" = "platform",
): Promise<T> {
  return withEvaluator(
    options,
    (evaluator) => action(new WshcmApi(evaluator, { projectDirectory: process.cwd() })),
    mode === "direct" ? "directObjectRead" : mode === "files" ? "directFileCall" : "directPlatformCall",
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
