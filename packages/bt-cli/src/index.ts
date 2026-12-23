#!/usr/bin/env node

import { COMPILE_MODES, DEFAULT_COMPILE_MODE } from "@boristype/bt-ir";
import { Command, Option, program } from "commander";
import packageInfo from "../package.json";

import { initCommand, buildCommand, linkCommand, artifactCommand, devCommand, pushCommand } from "./cli/commands";
import type { BtcCompileOptions } from "./core/building/types";
import { WshcmClient } from "@boristype/ws-client";
import { transportCommand } from "./cli/commands/transport";
import { uploadCommand, execCommand } from "./cli/commands/remote";
import { downloadCommand } from "./cli/commands/download";
import { objectsApplyCommand } from "./cli/commands/objects";
import { systemInfoCommand } from "./cli/commands/system";
import { editPageCommand, pageTreeCommand, copyPageTypeCommand, registerObjectManagement } from "./cli/commands/object-management";
import { registerPackageManagement } from "./cli/commands/package-management";
import { registerQueriesFields } from "./cli/commands/queries-fields";
import { jsonOutput } from "./cli/commands/platform";
import { registerCache } from "./cli/commands/cache";
import { registerResources } from "./cli/commands/resources";
import { registerLogs } from "./cli/commands/logs";
import { registerFileManagement } from "./cli/commands/files-management";

// Реэкспорт типов для обратной совместимости
export type { BtcCompileOptions, BtcConfiguration } from "./core/building/types";

program.name("btc").description(packageInfo.description).version(packageInfo.version);

// Команда init
program
  .command("init")
  .description("Initialize a BorisType project and create a tsconfig.json file")
  .action(async () => {
    await initCommand();
  });

// Команда build (по умолчанию)
program
  .command("build [files...]", { isDefault: true })
  .description("Transpile TypeScript to BorisScript")
  .option("--outDir <dir>", "Directory to save processed files")
  .option("--include-non-ts-files", "Process files that are not TypeScript", false)
  .option("--retain-non-ascii-characters", "Keep non-ASCII characters in source files", false)
  .option("--remove-comments", "Remove comments from source files", false)
  .addOption(new Option("--compile-mode <mode>", `Transpilation mode (default: ${DEFAULT_COMPILE_MODE})`).choices(COMPILE_MODES))
  .action(async (files: string[], options: BtcCompileOptions) => {
    await buildCommand(files, options);
  });

// Команда link
program
  .command("link")
  .description("Link modules and dependencies into dist structure")
  .option("--clean", "Clean dist directory and cache before linking", false)
  .option("--no-cache", "Do not use cache for node_modules (but do not delete it)")
  .option("--linking-system-as <mode>", 'How to link system packages: "standalone" or "component"', "component")
  .option("--external-runtime", "Skip linking system packages (runtime is managed externally)", false)
  .action(async (options: { clean?: boolean; cache?: boolean; linkingSystemAs?: string; externalRuntime?: boolean }) => {
    const systemMode = options.linkingSystemAs as "standalone" | "component" | undefined;
    // Commander парсит --no-cache как cache: false (по умолчанию cache: true)
    await linkCommand({
      clean: options.clean,
      noCache: options.cache === false,
      linkingSystemAs: systemMode,
      externalRuntime: options.externalRuntime,
    });
  });

// Команда artifact
program
  .command("artifact")
  .description("Create distribution archive from dist folder")
  .option("--clean", "Clean artifact directory before creating archives", false)
  .action(async (options: { clean?: boolean }) => {
    await artifactCommand(options);
  });

function transportOption() {
  return new Option("--transport <name>", "HCM transport (default: " + WshcmClient.defaultTransport + ")").choices(["kestrel"]);
}

function remoteOptions(command: Command) {
  return connectionOptions(command.addOption(transportOption()).addOption(installOption()));
}

function installOption() {
  return new Option("--transport-install <mode>", "Automatic or manual Kestrel installation").choices(["auto", "manual"]);
}

function connectionOptions(command: Command) {
  return command
    .option("--host <host>", "WSHCM server host")
    .option("--port <port>", "WSHCM server port", Number)
    .option("--username <username>", "Username for authentication")
    .option("--password <password>", "Password for authentication")
    .option("--https", "Use HTTPS", command.name() === "push" ? false : undefined);
}

program
  .command("dev")
  .description("Start development mode with watch")
  .addOption(transportOption())
  .addOption(installOption())
  .option("--no-push", "Disable auto-push to WSHCM server after linking")
  .action(devCommand);

remoteOptions(program.command("push").description("Upload changed dist files to HCM and run module initializers."))
  .option("--dry-run", "Compare SHA-256 and show planned changes without uploading or running initializers")
  .action(pushCommand);

remoteOptions(
  program.command("download <source> <destination>").description("Download a physical HCM file or directory tree to a new local path"),
)
  .option("--chunk-size <bytes>", "Raw bytes per request (default 262144, maximum 4194304)", Number)
  .action(downloadCommand);

remoteOptions(program.command("upload <source> <destination>").description("Upload a file or directory to an HCM directory in chunks"))
  .option("--chunk-size <bytes>", "Raw bytes per batch (default and maximum 4194304)", Number)
  .action(uploadCommand);

remoteOptions(
  program.command("exec <file>").description("Run a local UTF-8 BorisScript file once as the authenticated administrator and print JSON."),
).action(execCommand);

const files = remoteOptions(program.command("files").description("Manage HCM files and directories through Kestrel."));
registerFileManagement(files, remoteOptions);
registerLogs(program, remoteOptions);
registerResources(program, remoteOptions);
registerCache(program, remoteOptions);

const objects = program.command("objects").description("Manage individual platform objects");
remoteOptions(
  objects.command("apply <file>").description("Create, patch, ignore or trash one HCM object from <objectType>/<decimal ID>.xml"),
)
  .option("--dry-run", "Preview the changes on the server")
  .action(objectsApplyCommand);
registerObjectManagement(objects, remoteOptions);

const pageTypes = program.command("page-types").description("Manage LPE page types");
remoteOptions(pageTypes.command("tree <id>").description("Read ordered page zones, blocks and template issues"))
  .option("--json", "Include block settings and template IDs")
  .action(pageTreeCommand);
remoteOptions(pageTypes.command("edit <id>").description("Edit one block or subtree and verify the stored page tree"))
  .requiredOption("--change <json>", "Insert, move, update or remove a block (use - for stdin)")
  .option("--if-match <revision>", "Require the revision from page-types tree")
  .option("--json", "Print status and saved or deleted IDs")
  .action(editPageCommand);
remoteOptions(pageTypes.command("copy <id>").description("Copy a page type with its template elements and print the new page ID"))
  .requiredOption("--code <code>", "Unused code for the copied page")
  .option("--name <name>", "Name for the copy (defaults to the source name)")
  .option("--json", "Print the new ID as JSON")
  .action(copyPageTypeCommand);

registerPackageManagement(program, remoteOptions);
registerQueriesFields(program, remoteOptions);

const transport = program.command("transport").description("Manage this SDK's Kestrel transport on one HCM node");
for (const action of ["status", "install"] as const) {
  connectionOptions(
    transport
      .command(action)
      .description(action === "status" ? "Inspect Kestrel without installation" : "Install the bundled generation and check activation"),
  )
    .option("--json", "Print JSON")
    .action((options) => transportCommand(action, options));
}

for (const action of ["diagnostics", "generations"] as const) {
  connectionOptions(
    transport
      .command(action)
      .description(
        action === "diagnostics"
          ? "Inspect HCM transport queues, warmup, requests and generations"
          : "List installed transport generations and their last use",
      ),
  )
    .option("--json", "Print JSON")
    .action((options) => transportCommand(action, options));
}
for (const action of ["disable", "enable", "prune"] as const) {
  connectionOptions(
    transport
      .command(action + " <generation>")
      .description(
        action === "prune"
          ? "Preview removing one generation disabled at startup"
          : "Preview a generation marker change for the next restart",
      ),
  )
    .option("--apply", "Apply the change on the answering node")
    .option("--json", "Print JSON")
    .action((generation, options) => transportCommand(action, { ...options, generation }));
}

const system = program.command("system").description("Inspect the answering HCM node");
remoteOptions(system.command("info").description("Show HCM, database and OS versions and active settings"))
  .option("--report", "Return the full native About report, including configuration")
  .option("--json", "Print the SDK result as JSON")
  .action(systemInfoCommand);

program.parseAsync(process.argv).catch((error: unknown) => {
  if (error instanceof Error && "details" in error) console.error(jsonOutput(error.details));
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
