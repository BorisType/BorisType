import type { Command } from "commander";
import { wshcmSchemas, type WshcmCache } from "@boristype/ws-client";
import { withPlatformApi } from "./platform";

function display(r: Awaited<ReturnType<WshcmCache["page" | "document"]>>, json: boolean) {
  if (json) console.log(JSON.stringify(r));
  else {
    console.log("Node", JSON.stringify(r.node), "ID", r.id, r.status);
    if ("error" in r) console.error(JSON.stringify(r.error));
    else if ("entries" in r) {
      console.log("main", JSON.stringify(r.code), "useFcache=" + r.useFcache);
      if (r.refreshPath) console.log("Rebuild in browser", r.refreshPath);
      for (const row of r.entries)
        console.log("Cache", row.cacheId, "site", row.siteId, "locale", JSON.stringify(row.locale), "memory", row.memory);
    } else console.log("Document", JSON.stringify(r.type), "memory", r.memory);
  }
  if ("error" in r) process.exitCode = 1;
}

export function registerCache(program: Command, remoteOptions: (command: Command) => Command) {
  const group = program.command("cache").description("Inspect one HCM node and reconcile a specific cache entry");
  const command = (name: string, help: string) =>
    remoteOptions(group.command(name).description(help)).option("--json", "Print structured JSON");
  command("page <id>", "Compare WTLP main cache entries with their saved copies by site and language")
    .option("--evict <cacheId>", "Evict only the differing entry on this node. The saved page remains intact")
    .action(async (id, options) => {
      const input = wshcmSchemas.cache.page.parse({ id, evict: options.evict });
      display(await withPlatformApi(options, (api) => api.cache.page(input)), options.json);
    });
  command("document <id>", "Compare a document in the node cache with storage")
    .option("--refresh", "Replace an existing, differing cached copy from storage")
    .action(async (id, options) => {
      const input = wshcmSchemas.cache.document.parse({ id, refresh: options.refresh });
      display(await withPlatformApi(options, (api) => api.cache.document(input)), options.json);
    });
}
