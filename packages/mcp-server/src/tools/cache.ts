import type { McpServer } from "@modelcontextprotocol/server";
import { wshcmSchemas, type WshcmApi } from "@boristype/ws-client";
import { toolResult } from "./result.js";

export function registerCacheTools(server: McpServer, api: WshcmApi) {
  const annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
  async function report(run: () => Promise<{ status: string }>) {
    let failed = false;
    const result = await toolResult(async () => {
      const value = await run();
      failed = value.status === "not_attempted" || value.status === "unknown";
      return JSON.stringify(value);
    });
    return failed ? { ...result, isError: true } : result;
  }
  server.registerTool(
    "wshcm_page_cache",
    {
      description:
        "Inspect the WTLP main cache for one web_mode ID on the answering node. Each cacheId identifies one saved site and locale. Compare ordinaryPath with lpe_preview=1. To rebuild the saved page, open refreshPath in the correct portal context. Use evict only for a differing memory entry after checking the saved page. It removes that one key, preserves shared data and does not render the page. Verify the ordinary URL including deferred content on each node.",
      inputSchema: wshcmSchemas.cache.page,
      annotations,
    },
    (input) => report(() => api.cache.page(input)),
  );
  server.registerTool(
    "wshcm_document_cache",
    {
      description:
        "Compare GetOptCachedDoc with OpenDoc for one document ID on the answering node. Optional refresh replaces only a mismatching cached document without unsaved changes. Never populates a miss, saves a document or refreshes other nodes. On unknown, inspect again before acting.",
      inputSchema: wshcmSchemas.cache.document,
      annotations,
    },
    (input) => report(() => api.cache.document(input)),
  );
}
