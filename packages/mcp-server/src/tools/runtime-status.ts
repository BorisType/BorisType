import type { McpServer } from "@modelcontextprotocol/server";
import { getBundledKestrelIdentity, WshcmRequestError, wshcmSchemas, type WshcmApi, type WshcmClient } from "@boristype/ws-client";
import { defaultConnectionTimeoutMs } from "../types.js";
import { toolResult } from "./result.js";

/** Kestrel probes the loader. SOAP prepares the standalone file runtime. */
export function registerRuntimeStatusTool(
  server: McpServer,
  api: WshcmApi,
  kestrel?: WshcmClient,
  timeoutMs = defaultConnectionTimeoutMs,
): void {
  if (kestrel) {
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
    return;
  }
  server.registerTool(
    "wshcm_runtime_status",
    {
      description:
        "Automatically prepare the packaged file runtime and return status, reason, changed, expected/installed/loaded identities and process. Call with {} to diagnose a file operation. Preparation may install files and load assemblies. " +
        "ready applies to the answering HCM process. restart_required means the process still has another build loaded. After restarting that process, check again. blocked carries a diagnostic reason. Timeout does not cancel preparation. For HCM and database versions use wshcm_get_system_info.",
      inputSchema: wshcmSchemas.runtimeStatus,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    () => toolResult(async () => JSON.stringify(await api.runtime.ensure())),
  );
}
