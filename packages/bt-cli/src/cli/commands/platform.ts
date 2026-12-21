import { readFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { WshcmApi } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { createRemoteClient } from "./remote";

export function kestrelApi(options: PushCommandOptions): WshcmApi {
  return new WshcmApi(createRemoteClient(options).createEvaluator(), { projectDirectory: process.cwd() });
}

export async function withPlatformApi<T>(options: PushCommandOptions, action: (api: WshcmApi) => Promise<T>): Promise<T> {
  return action(kestrelApi(options));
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
