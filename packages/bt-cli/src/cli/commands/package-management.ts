import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import {
  importPackageFileSchema,
  packageSchemas,
  type ExportPackageInput,
  type ImportPackageFileInput,
  type InspectPackageResult,
  type PackageOperation,
} from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { jsonOutput, readUtf8, withPlatformApi } from "./platform";

type RemoteOptions = PushCommandOptions & { json?: boolean };
type ExportOptions = RemoteOptions & {
  out: string;
  schema?: string;
  ids?: string;
  ifMatch?: string;
} & Pick<ExportPackageInput, "customTemplates" | "includeCategories" | "includeRelatedObjects" | "includeFiles" | "includeAssessmentItems">;
type ImportOptions = RemoteOptions & Omit<ImportPackageFileInput, "inputPath" | "objectIds"> & { ids?: string };

async function readIds(path: string | undefined): Promise<string[] | undefined> {
  if (path === undefined) return;
  const text = (await readUtf8(path)).trim();
  const values: unknown = text.startsWith("[")
    ? JSON.parse(text)
    : text
        .split(/\r?\n/)
        .map((id) => id.trim())
        .filter(Boolean);
  if (!Array.isArray(values) || !values.length || !values.every((id) => typeof id === "string"))
    throw new Error("--ids requires one decimal ID per line or a JSON array of decimal strings");
  return values;
}

function showReceipt(receipt: PackageOperation) {
  console.log(`${receipt.operation} ${receipt.operationId}  ${receipt.status} (${receipt.phase})`);
  console.log(`Verification    ${receipt.verification}`);
  if (receipt.reportIds.length) console.log(`Report IDs      ${receipt.reportIds.join(", ")}`);
  if (receipt.downloadIds.length) console.log(`Download IDs    ${receipt.downloadIds.join(", ")}`);
  if (receipt.error) console.log(receipt.error);
}

function checkStatus(status: PackageOperation["status"]) {
  if (status === "partial" || status === "failed" || status === "unknown") process.exitCode = 1;
}

async function exportPackage(options: ExportOptions) {
  const { schema, customTemplates, includeCategories, includeRelatedObjects, includeFiles, includeAssessmentItems } = options;
  if (
    schema !== undefined &&
    [options.ids, customTemplates, includeCategories, includeRelatedObjects, includeFiles, includeAssessmentItems].some(
      (value) => value !== undefined,
    )
  )
    throw new Error("Use --schema alone to export its saved membership and settings");
  if (options.ifMatch !== undefined && schema === undefined) throw new Error("--if-match requires --schema");
  if (schema === undefined && options.ids === undefined && !customTemplates)
    throw new Error("Specify --ids, --custom-templates or --schema");

  const selection =
    schema === undefined
      ? packageSchemas.exportPackage.parse({
          objectIds: await readIds(options.ids),
          customTemplates,
          includeCategories,
          includeRelatedObjects,
          includeFiles,
          includeAssessmentItems,
          outputPath: options.out,
        })
      : undefined;
  const result = await withPlatformApi(options, async ({ packages }) => {
    if (selection) return packages.exportPackage(selection);
    const current = await packages.getSchema({ schemaId: schema!, limit: 1 });
    if (options.ifMatch !== undefined && options.ifMatch !== current.revision)
      throw new Error(`Package schema revision mismatch. Current revision is ${current.revision}`);
    return packages.exportPackage({ schemaId: current.schemaId, revision: current.revision, outputPath: options.out });
  });
  if (options.json) console.log(jsonOutput(result));
  else {
    showReceipt(result.operation);
    console.log(`ZIP             ${result.file.path}`);
    console.log(`SHA-256         ${result.artifact.sha256}`);
    console.log(`Objects         ${result.objects.total}`);
    if (result.customTemplateTypes.length) console.log(`Custom fields   ${result.customTemplateTypes.join(", ")}`);
    if (result.missingCount) console.log(`Missing objects (${result.missingCount})   ${result.missingIds.join(", ")}`);
    if (result.missingCustomTemplates.length) console.log(`Missing types   ${result.missingCustomTemplates.join(", ")}`);
    for (const error of result.errors) console.log(error);
    if (result.cleanupError) console.error(result.cleanupError);
  }
  checkStatus(result.status);
}

function showInspection(result: InspectPackageResult, compare?: boolean) {
  console.log(`SHA-256         ${result.artifact.sha256}`);
  console.log(`Items           ${result.items.length} of ${result.total} (offset ${result.offset})`);
  for (const item of result.items) {
    if (item.kind === "object") {
      console.log(
        `Object  ${item.id}  ${item.type}  ${JSON.stringify(item.name)}  [${item.packageId}]${item.conflict ? "  ID conflict" : ""}`,
      );
      const c = item.comparison;
      if (c) {
        console.log("  " + c.status + (c.incomplete ? " (incomplete)" : ""));
        if (c.changedFields?.length) console.log("  Fields", JSON.stringify(c.changedFields));
        if (c.missingIds?.length) console.log("  Missing IDs", c.missingIds.join(", "));
        if (c.unreadableIds?.length) console.log("  Unreadable IDs", c.unreadableIds.join(", "));
        if (c.missingMode) console.log("  Missing mode", JSON.stringify(c.missingMode));
      }
    } else {
      const details = [
        item.serverVersion && `HCM ${item.serverVersion}`,
        item.versionMismatch && "version mismatch",
        item.alreadyImported && "already imported",
        item.hasCustomTemplates && `custom fields (${(item.customTemplateTypes ?? []).join(", ")})`,
        item.hasAccessRoles && "access roles",
        item.hasLists && "lists",
        item.deletionCount && `${item.deletionCount} deletions`,
      ].filter(Boolean);
      console.log(`Package ${item.packageId}  ${item.type}  ${details.join(", ")}`.trimEnd());
    }
  }
  const next = result.offset + result.items.length;
  if (next < result.total) console.log(`Next page       --offset ${next} --limit ${result.limit}${compare ? " --compare" : ""}`);
}

async function inspectPackage(path: string, options: RemoteOptions & { offset?: number; limit?: number; compare?: boolean }) {
  const input = packageSchemas.inspectPackage.parse({
    inputPath: path,
    offset: options.offset,
    limit: options.limit,
    compare: options.compare,
  });
  const result = await withPlatformApi(options, ({ packages }) => packages.inspectPackage(input));
  if (options.json) console.log(jsonOutput(result));
  else showInspection(result, options.compare);
}

async function importPackage(path: string, options: ImportOptions) {
  const operationId = options.operationId?.toLowerCase() ?? randomUUID();
  const input = importPackageFileSchema.parse({
    inputPath: path,
    operationId,
    objectIds: await readIds(options.ids),
    packageIds: options.packageIds,
    skipConflictingIds: options.skipConflictingIds,
    allowVersionMismatch: options.allowVersionMismatch,
    allowReimport: options.allowReimport,
    includeCustomTemplates: options.includeCustomTemplates,
    includeAccessRoles: options.includeAccessRoles,
    includeFiles: options.includeFiles,
    includeDeletions: options.includeDeletions,
    includeLists: options.includeLists,
  });
  console.error(`Import operation ID  ${operationId}`);
  const result = await withPlatformApi(options, ({ packages }) => packages.importPackageFile(input));
  if (options.json) console.log(jsonOutput(result));
  else showReceipt(result);
  checkStatus(result.status);
}

async function packageStatus(operationId: string, options: RemoteOptions) {
  const input = packageSchemas.getOperation.parse({ operationId });
  const result = await withPlatformApi(options, ({ packages }) => packages.getOperation(input));
  if (options.json) console.log(jsonOutput(result));
  else showReceipt(result);
  checkStatus(result.status);
}

export function registerPackageManagement(program: Command, remoteOptions: (command: Command) => Command): void {
  const packages = program.command("packages").description("Transfer native HCM object packages between projects and servers");
  const command = (name: string, description: string) =>
    remoteOptions(packages.command(name).description(description)).option("--json", "Print the SDK result as JSON");
  const idsHelp = "Object IDs, one decimal ID per line or a JSON array of strings (use - for stdin)";
  command("check", "Check package membership against direct dependencies on the source node")
    .option("--schema <id>", "Check all members of this saved schema")
    .option("--ids <file>", idsHelp)
    .option("--offset <number>", "Number of source documents to skip", Number)
    .option("--limit <number>", "Number of source documents to inspect (1-50, default 25)", Number)
    .action(async (options) => {
      const input = packageSchemas.checkDependencies.parse({
        schemaId: options.schema,
        objectIds: await readIds(options.ids),
        offset: options.offset,
        limit: options.limit,
      });
      const result = await withPlatformApi(options, ({ packages }) => packages.checkDependencies(input), "direct");
      if (options.json) return console.log(jsonOutput(result));
      console.log("Checked " + result.scope.sourceIds.length + " of " + result.scope.objectCount + " objects");
      for (const link of result.links)
        console.log(
          (link.included ? "included" : "missing") +
            " " +
            link.sourceId +
            " / " +
            link.field +
            " -> " +
            link.targetId +
            " (" +
            link.basis +
            ")",
        );
      if (result.incomplete) console.error("Partial check. Review --json for skipped fields and unreadable objects.");
      if (result.nextOffset !== null) console.error("Next page: --offset " + result.nextOffset);
    });
  command("export", "Export selected objects and custom fields, or the contents of a saved schema")
    .requiredOption("--out <zip>", "Create a new ZIP file in the project")
    .option("--schema <id>", "Export this saved schema")
    .option("--if-match <revision>", "Require this revision of the common schema document")
    .option("--ids <file>", idsHelp)
    .option("--custom-templates <type...>", "Include custom field and page definitions for these native object types")
    .option("--include-categories", "Include categories of selected objects")
    .option("--include-related-objects", "Include related objects found by the native XMD traversal")
    .option("--include-files", "Include resource files of selected objects")
    .option("--include-assessment-items", "Include questions of selected assessment sections")
    .action(exportPackage);
  command("inspect <zip>", "Preview package contents and conflicts on the target server")
    .option("--compare", "Compare up to 25 preview rows with the target node and check dependencies")
    .option("--offset <number>", "Number of preview items to skip (default 0)", Number)
    .option("--limit <number>", "Maximum number of preview items to display (1–1000, default 100)", Number)
    .action(inspectPackage);
  command("import <zip>", "Import all objects from the ZIP or an explicit subset")
    .option("--operation-id <uuid>", "Identify this import for later receipt lookup")
    .option("--package-ids <id...>", "Restrict import to these nested package IDs")
    .option("--ids <file>", idsHelp)
    .option("--skip-conflicting-ids", "Skip objects whose ID already belongs to a different type")
    .option("--allow-version-mismatch", "Allow a different source HCM version")
    .option("--allow-reimport", "Allow previously imported packages")
    .option("--include-custom-templates", "Import custom field and page definitions")
    .option("--include-access-roles", "Import access roles")
    .option("--include-files", "Import files")
    .option("--include-deletions", "Apply packaged object deletions")
    .option("--include-lists", "Import lists")
    .action(importPackage);
  command("status <operation-id>", "Read the operation receipt on the same target and account").action(packageStatus);
}
