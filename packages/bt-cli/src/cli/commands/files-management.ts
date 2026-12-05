import { type Command } from "commander";
import { wshcmSchemas, type WshcmApi } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { jsonOutput, readJsonOption, readUtf8, withPlatformApi } from "./platform";

const schemas = wshcmSchemas.files;
type Options = PushCommandOptions & { json?: boolean };
type TextOptions = Options & { ifMatch?: string };
type SearchInput = Parameters<WshcmApi["files"]["search"]>[0];

async function readForMutation(files: WshcmApi["files"], path: string, ifMatch?: string) {
  let page = await files.read({ path });
  const { sha256, totalLength } = page;
  if (ifMatch !== undefined && ifMatch.toLowerCase() !== sha256) throw new Error(`SHA-256 conflict for ${path}. Current hash is ${sha256}`);
  if (page.startOffset !== 0 || page.startLine !== 1) throw new Error("Incomplete initial file read");
  while (page.endOffset < totalLength) {
    const startLine = page.endLine + 1;
    const startOffset = page.endOffset;
    const next = await files.read({ path, startLine, readToken: page.readToken });
    if (next.sha256 !== sha256 || next.totalLength !== totalLength) throw new Error(`File changed while reading ${path}`);
    if (next.startLine !== startLine || next.startOffset !== startOffset || next.endOffset <= startOffset)
      throw new Error("Incomplete file read");
    page = next;
  }
  return page.readToken;
}

export function registerFileManagement(files: Command, remoteOptions: (command: Command) => Command) {
  const command = (name: string, description: string) =>
    remoteOptions(files.command(name).description(description)).option("--json", "Print structured JSON");
  // Connection options may precede the verb, as in the existing JSON Lines interface.
  const run = <T>(options: Options, action: (files: WshcmApi["files"]) => Promise<T>) =>
    withPlatformApi({ ...files.opts(), ...options }, (api) => action(api.files), "files");
  const ifMatch = (cmd: Command) =>
    cmd.option("--if-match <sha256>", "Require the original byte hash reported by files read --json", (value) =>
      schemas.edit.shape.expectedSha256.unwrap().parse(value),
    );

  command("read <url>", "Read UTF-8 text, optionally selecting an inclusive range of lines")
    .option("--start-line <n>", "First line, starting at 1", Number)
    .option("--end-line <n>", "Last line to include", Number)
    .action(async (path: string, options: Options & { startLine?: number; endLine?: number }) => {
      const input = schemas.read.parse({ path, startLine: options.startLine, endLine: options.endLine });
      const { readToken: _, ...result } = await run(options, (fs) => fs.read(input));
      if (options.json) console.log(jsonOutput(result));
      else process.stdout.write(result.content);
    });

  ifMatch(command("write <url>", "Create a text file from a local file or stdin"))
    .requiredOption("--from <file>", "Local UTF-8 file or - for stdin")
    .option("--overwrite", "Replace an existing text file after reading its current version")
    .action(async (path: string, options: TextOptions & { from: string; overwrite?: boolean }) => {
      if (options.ifMatch && !options.overwrite) throw new Error("--if-match for files write requires --overwrite");
      const args = schemas.write.parse({ path, content: await readUtf8(options.from), mode: "create" });
      const result = await run(options, async (fs) => {
        if (!options.overwrite) return fs.write(args);
        const readToken = await readForMutation(fs, path, options.ifMatch);
        return fs.write({ ...args, mode: "overwrite", readToken });
      });
      console.log(options.json ? jsonOutput(result) : `Wrote ${result.bytesWritten} bytes to ${path} (SHA-256 ${result.sha256})`);
    });

  ifMatch(command("edit <url>", "Apply ordered, unique text replacements to a file"))
    .requiredOption("--edits <json>", 'JSON array of {"oldText":"...","newText":"..."}, or - for stdin')
    .option("--dry-run", "Preview the edited text")
    .action(async (path: string, options: TextOptions & { edits: string; dryRun?: boolean }) => {
      const edits = schemas.edit.shape.edits.parse(await readJsonOption(options.edits, "--edits"));
      const result = await run(options, async (fs) => {
        const readToken = await readForMutation(fs, path, options.ifMatch);
        return fs.edit({ path, edits, readToken, expectedSha256: options.ifMatch, dryRun: options.dryRun });
      });
      if (options.json) return console.log(jsonOutput(result));
      console.log(`${path} — ${result.status}, ${result.editsCount} edit(s), SHA-256 ${result.sha256}`);
      if (result.content !== undefined) process.stdout.write(result.content);
    });

  command("list <url>", "List immediate directory entries").action(async (path: string, options: Options) => {
    const result = await run(options, (fs) => fs.list({ path }));
    if (options.json) return console.log(jsonOutput(result));
    for (const entry of result.entries) console.log(entry.name + (entry.isSymbolicLink ? "@" : entry.isDirectory ? "/" : ""));
  });

  command("info <url>", "Read file or directory metadata").action(async (path: string, options: Options) => {
    const result = await run(options, (fs) => fs.info({ path }));
    if (options.json) return console.log(jsonOutput(result));
    console.log(`${result.name} — ${result.isDirectory ? "directory" : result.sizeBytes + " bytes"}, modified ${result.modifiedUtc}`);
  });

  command("mkdir <url>", "Create a directory and missing parents").action(async (path: string, options: Options) => {
    const result = await run(options, (fs) => fs.mkdir({ path }));
    console.log(options.json ? jsonOutput(result) : `${result.created ? "Created" : "Already exists"} ${path}`);
  });

  command("move <from> <to>", "Move a file to an unused destination").action(
    async (source: string, destination: string, options: Options) => {
      const result = await run(options, (fs) => fs.move({ source, destination }));
      console.log(options.json ? jsonOutput(result) : `Moved ${source} to ${destination}`);
    },
  );

  command("delete <url>", "Delete a single physical file").action(async (path: string, options: Options) => {
    const result = await run(options, (fs) => fs.delete({ path }));
    console.log(options.json ? jsonOutput(result) : `Deleted ${path}`);
  });

  command("search <url>", "Find files by glob or matching lines of text")
    .option("--glob <pattern>", "Match relative paths or basenames")
    .option("--exclude <patterns...>", "Exclude matching paths and prune matching directories")
    .option("--query <text>", "Find lines containing text")
    .option("--regex", "Interpret the query as a .NET regular expression")
    .option("--ignore-case", "Match content case-insensitively")
    .option("--max-results <n>", "Maximum number of hits", Number)
    .option("--max-entries <n>", "Maximum entries to visit", Number)
    .option("--max-depth <n>", "Maximum directory depth", Number)
    .option("--max-file-bytes <n>", "Maximum bytes per file", Number)
    .option("--max-total-bytes <n>", "Maximum bytes to read", Number)
    .option("--max-line-length <n>", "Maximum UTF-16 units per line", Number)
    .option("--timeout-ms <ms>", "Cooperative time budget", Number)
    .action(async (path: string, options: Options & SearchInput & { glob?: string; exclude?: string[] }) => {
      const { query, regex, ignoreCase, maxResults, maxEntries, maxDepth, maxFileBytes, maxTotalBytes, maxLineLength, timeoutMs } = options;
      const input = schemas.search.parse({
        path,
        pattern: options.glob,
        excludePatterns: options.exclude,
        query,
        regex,
        ignoreCase,
        maxResults,
        maxEntries,
        maxDepth,
        maxFileBytes,
        maxTotalBytes,
        maxLineLength,
        timeoutMs,
      });
      const result = await run(options, (fs) => fs.search(input));
      if (options.json) return console.log(jsonOutput(result));
      for (const hit of result.matches)
        console.log(hit.line === undefined ? hit.path : `${hit.path}:${hit.line}:${hit.column}\t${hit.text}`);
      const { visitedEntries, filesRead, readBytes } = result.stats;
      console.log(`${result.matches.length} matches, ${visitedEntries} entries visited, ${filesRead} files read (${readBytes} bytes)`);
      if (result.limitReason) console.log(`Search truncated (${result.limitReason})`);
      for (const [reason, count] of Object.entries(result.skipped)) if (count) console.log(`Skipped ${reason}: ${count}`);
    });
}
