import type { McpServer } from "@modelcontextprotocol/server";
import { getBundledKestrelIdentity, WshcmRequestError, wshcmSchemas, type WshcmClient } from "@boristype/ws-client";
import { defaultConnectionTimeoutMs } from "../types.js";
import { toolResult } from "./result.js";

export function registerRuntimeStatusTool(server: McpServer, kestrel: WshcmClient, timeoutMs = defaultConnectionTimeoutMs): void {
  server.registerTool(
    "wshcm_runtime_status",
    {
      description:
        "Check this SDK's Kestrel transport without installing it. active includes runtime.registration and runtime.restart. missing requires installation or a pending restart. conflict means a different build is installed for this transportId.",
      inputSchema: wshcmSchemas.runtimeStatus,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    () =>
      toolResult(async () => {
        const expected = await getBundledKestrelIdentity();
        try {
          const live = await kestrel.getTransportStatus({ timeoutMs });
          return JSON.stringify(
            live.buildId === expected.buildId ? { status: "active", ...live } : { status: "conflict", expected, ...live },
          );
        } catch (error) {
          if (error instanceof WshcmRequestError && error.statusCode === 404) return JSON.stringify({ status: "missing", expected });
          throw error;
        }
      }),
  );
  server.registerTool(
    "wshcm_runtime_diagnostics",
    {
      description:
        "Inspect this HCM node's Kestrel uptime, BorisScript warmup, generation usage, queues, request durations, errors and uploads. No installation or changes. Counters reset on process restart.",
      inputSchema: wshcmSchemas.runtimeStatus,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    () => toolResult(async () => JSON.stringify(await kestrel.getTransportDiagnostics({ timeoutMs }))),
  );
}
