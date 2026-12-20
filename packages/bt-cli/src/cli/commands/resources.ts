import type { Command } from "commander";
import { wshcmSchemas } from "@boristype/ws-client";
import { kestrelApi } from "./platform";

export function registerResources(program: Command, remoteOptions: (command: Command) => Command) {
  const group = program.command("resources").description("Inspect logical HCM resources through Kestrel");
  remoteOptions(
    group.command("inspect <url>").description("Compare LoadUrlData with the physical file. The HCM provider may populate SQL on read"),
  )
    .option("--content", "Show the logical bytes as UTF-8 or base64, without redaction")
    .option("--json", "Print structured JSON")
    .action(async (url, options) => {
      const input = wshcmSchemas.inspectResource.parse({ url, includeContent: options.content });
      const info = await kestrelApi(options, "resources").inspectResource(input);
      if (options.json) return console.log(JSON.stringify(info));
      console.log("Node", JSON.stringify(info.node));
      for (const name of ["logical", "physical"] as const) {
        const item = info[name];
        console.log(name, item.status === "ok" ? item.size + " bytes sha256 " + item.sha256 : item.status);
      }
      console.log("Comparison", info.sameBytes === null ? "unavailable" : info.sameBytes ? "same" : "different");
      if ("content" in info.logical) console.log(info.logical.encoding, JSON.stringify(info.logical.content));
      console.log("HCM may populate SQL storage on read.");
    });
}
