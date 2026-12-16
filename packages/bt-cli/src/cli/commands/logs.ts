import { setTimeout as delay } from "node:timers/promises";
import { type Command } from "commander";
import { wshcmSchemas } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { withPlatformApi } from "./platform";

type Options = PushCommandOptions & { limit?: number; cursor?: number; follow?: boolean; json?: boolean };

async function read(name: string, contains: string | undefined, options: Options) {
  const input = wshcmSchemas.logs.read.parse({ name, contains, limit: options.limit, cursor: options.cursor });
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (options.follow) {
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
  }
  try {
    await withPlatformApi(
      options,
      async ({ logs }) => {
        do {
          const page = await logs.read(input);
          if (options.json) {
            if (!options.follow || input.cursor !== page.next) console.log(JSON.stringify(page));
          } else {
            for (const line of page.lines) console.log(line);
            if (page.omitted) console.error("Showing the tail only. Use --cursor 0 to read from the beginning.");
            if (page.more && !options.follow) console.error("More data available at --cursor " + page.next);
          }
          if (!options.follow) return;
          input.cursor = page.next;
          if (!page.more)
            await delay(1000, undefined, { signal: stop.signal }).catch((error) => {
              if (!stop.signal.aborted) throw error;
            });
        } while (!stop.signal.aborted);
      },
      "files",
    );
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

export function registerLogs(program: Command, remoteOptions: (command: Command) => Command) {
  const group = program.command("logs").description("Inspect the answering node's physical HCM logs");
  const command = (name: string, description: string) =>
    remoteOptions(group.command(name).description(description)).option("--json", "Print structured JSON");
  command("list", "List log file names")
    .option("--prefix <prefix>", "Filter names by literal prefix")
    .action(async (options) => {
      const result = await withPlatformApi(options, ({ logs }) => logs.list({ prefix: options.prefix }), "files");
      if (options.json) console.log(JSON.stringify(result));
      else {
        for (const name of result.names) console.log(name);
        if (result.truncated) console.error("Log list truncated. Narrow the prefix.");
      }
    });
  const readCommand = (name: string, description: string) =>
    command(name, description)
      .option("--limit <number>", "Maximum lines per page (1-200, default 50)", Number)
      .option("--cursor <byte>", "Read forward from a byte position instead of the tail", Number)
      .option("-f, --follow", "Poll for appended lines until interrupted");
  readCommand("tail <name>", "Show the last lines").action((name, options) => read(name, undefined, options));
  readCommand("search <name> <text>", "Find a literal substring in a bounded page").action(read);
}
