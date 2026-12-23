import { readCustomFieldDeclaration, wshcmSchemas, type CustomFieldDeclaration, type CustomFieldDefinitions } from "@boristype/ws-client";
import type { Command } from "commander";
import type { PushCommandOptions } from "../../core/pushing/types";
import { jsonOutput, readJsonOption, readUtf8, withPlatformApi } from "./platform";

type OutputOptions = PushCommandOptions & { json?: boolean };
type ScopeOptions = OutputOptions & { templateId?: string };

async function xqueryCommand(options: OutputOptions & { file?: string; maxRows?: number }) {
  const path = options.file ?? "-";
  if (path === "-" && process.stdin.isTTY) throw new Error("Pass --file <file> or pipe the query to stdin");
  const input = wshcmSchemas.xquery.parse({ query: await readUtf8(path), maxRows: options.maxRows });
  const result = await withPlatformApi(options, (api) => api.xquery(input));
  if (options.json) return console.log(jsonOutput(result));
  for (const row of result.rows) console.log(jsonOutput(row));
  console.log(`${result.returnedRows} row(s)${result.truncated ? `, truncated (${result.limitReason} limit)` : ""}`);
}

async function runAgentCommand(
  agentId: string,
  options: OutputOptions & { params?: string; wait?: number; objectId?: string; objectIds?: string[] },
) {
  const input = wshcmSchemas.runAgent.parse({
    agentId,
    mode: options.wait === undefined ? "async" : "sync",
    waitTimeoutMs: options.wait,
    params: options.params === undefined ? undefined : await readJsonOption(options.params, "--params"),
    objectId: options.objectId,
    objectIds: options.objectIds,
  });
  const result = await withPlatformApi(options, (api) => api.runAgent(input));
  if (options.json) return console.log(jsonOutput(result));
  const descriptions = {
    accepted: "launch accepted",
    ended: "agent thread ended",
    wait_timeout: "wait expired",
  };
  console.log(`Agent ${result.agentId}: ${descriptions[result.status]}${result.threadId ? ` (thread ${result.threadId})` : ""}`);
}

async function listCustomFields(objectType: string, options: OutputOptions & { offset?: number; limit?: number }) {
  const input = wshcmSchemas.customFields.list.parse({ objectType, offset: options.offset, limit: options.limit });
  const result = await withPlatformApi(options, (api) => api.customFields.list(input));
  if (options.json) return console.log(jsonOutput(result));
  const common = result.common;
  console.log(
    `Common fields for ${objectType}: ${common ? `${common.fieldCount} field(s), ${common.pageCount} page(s)` : "no definition"}`,
  );
  console.log(`Templates: ${result.templates.length} of ${result.total} (offset ${result.offset})`);
  if (result.templateType) {
    console.log(`Template type: ${result.templateType}${result.templateSelector ? ` (selector ${result.templateSelector})` : ""}`);
  }
  for (const template of result.templates) {
    console.log(
      [template.templateId, template.title, `${template.fieldCount} field(s), ${template.pageCount} page(s)`].filter(Boolean).join("\t"),
    );
  }
}

function showDefinition(result: CustomFieldDefinitions) {
  const { scope, revision, exists, pages, fields } = result;
  console.log(
    `${scope.objectType}${scope.templateId ? ` (template ${scope.templateId})` : " (common definition)"}: ${exists ? "present" : "absent"}`,
  );
  console.log(`Revision: ${revision}`);
  console.log(`Pages (${pages.length})`);
  function showSettings(settings: Record<string, unknown>) {
    for (const [key, value] of Object.entries(settings)) {
      if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
      console.log(`    ${key} = ${jsonOutput(value)}`);
    }
  }
  for (const { id, title, ...settings } of pages) {
    console.log(`  ${id}\t${title}`);
    showSettings(settings);
  }
  console.log(`Fields (${fields.length})`);
  for (const { name, type, title, pageId, ...settings } of fields) {
    console.log(`  ${name}\t${type}\t${title}${pageId ? `\tpage ${pageId}` : ""}`);
    showSettings(settings);
  }
}

function customFieldScope(objectType: string, templateId?: string) {
  return wshcmSchemas.customFields.get.shape.scope.parse(templateId === undefined ? { objectType } : { objectType, templateId });
}

async function getCustomFields(objectType: string, options: ScopeOptions) {
  const scope = customFieldScope(objectType, options.templateId);
  const result = await withPlatformApi(options, (api) => api.customFields.get({ scope }));
  if (options.json) return console.log(jsonOutput(result));
  showDefinition(result);
}

async function pullCustomFields(objectType: string, options: ScopeOptions) {
  const scope = customFieldScope(objectType, options.templateId);
  const result = await withPlatformApi(options, (api) => api.customFields.pull({ scope }));
  console.log(options.json ? jsonOutput(result) : result.file.path);
}

type ChangeOptions = OutputOptions & { dryRun?: boolean; ifMatch?: string };

async function applyCustomFields(filename: string, options: ChangeOptions) {
  const declaration = await readCustomFieldDeclaration(filename, { projectDirectory: process.cwd() });
  if (declaration.ignored) {
    const result = { scope: declaration.scope, status: "ignored", changed: false, dryRun: !!options.dryRun, writeStatus: "not_attempted" };
    return console.log(options.json ? jsonOutput(result) : "Ignored " + filename);
  }
  return updateCustomFields(declaration, options);
}

async function patchCustomFields(objectType: string, options: ScopeOptions & ChangeOptions & { ops: string }) {
  const scope = customFieldScope(objectType, options.templateId);
  const operations = wshcmSchemas.customFields.patch.shape.operations.parse(await readJsonOption(options.ops, "--ops"));
  return updateCustomFields({ scope, operations }, options);
}

async function updateCustomFields({ scope, operations }: CustomFieldDeclaration, options: ChangeOptions) {
  const ifMatch = wshcmSchemas.customFields.patch.shape.revision.optional().parse(options.ifMatch);
  const result = await withPlatformApi(options, async (api) => {
    const { revision } = await api.customFields.get({ scope });
    if (ifMatch !== undefined && revision !== ifMatch) throw new Error(`Custom field revision mismatch (current revision ${revision})`);
    return api.customFields.patch({ scope, operations, revision, dryRun: options.dryRun });
  });
  if (options.json) return console.log(jsonOutput(result));
  console.log(`${result.dryRun ? "Preview" : "Patch"}: ${result.changed ? "changed" : "no changes"} (write status ${result.writeStatus})`);
  showDefinition(result);
}

export function registerQueriesFields(program: Command, remoteOptions: (command: Command) => Command): void {
  function remote(command: Command) {
    return remoteOptions(command).option("--json", "Print the SDK result as JSON");
  }
  remote(program.command("xquery").description("Run a catalog query or sql: query from UTF-8 text"))
    .option("--file <file>", "Read the query from a file (default: stdin)")
    .option("--max-rows <n>", "Maximum returned rows (1–1000, default 100)", Number)
    .action(xqueryCommand);

  const agents = program.command("agents").description("Run existing HCM agents");
  remote(agents.command("run <id>").description("Start a server agent by exact decimal ID"))
    .option("--params <json>", "JSON object of declared parameter names and string values, or - for stdin")
    .option("--object-id <id>", "Object ID for OBJECT_ID")
    .option("--object-ids <ids...>", "Space-separated object IDs for OBJECTS_ID_STR")
    .option("--wait <ms>", "Wait up to 1–20000 ms for the agent thread to end", Number)
    .action(runAgentCommand);

  const fields = program.command("custom-fields").description("Inspect and edit configured custom field definitions");
  remote(fields.command("list <type>").description("List registered templates and common field counts"))
    .option("--offset <n>", "Number of templates to skip", Number)
    .option("--limit <n>", "Maximum templates on this page (1–100, default 50)", Number)
    .action(listCustomFields);
  remote(fields.command("get <type>").description("Show the ordered fields and pages for a definition"))
    .option("--template-id <id>", "Read the definition for this template ID")
    .action(getCustomFields);
  remote(fields.command("pull <type>").description("Create a project XML declaration for configured fields and pages"))
    .option("--template-id <id>", "Select the definition for this template ID")
    .action(pullCustomFields);
  remote(fields.command("apply <file>").description("Merge fields and pages from a project XML declaration"))
    .option("--if-match <revision>", "Require this revision from a previous read")
    .option("--dry-run", "Preview the resulting definition")
    .action(applyCustomFields);
  remote(fields.command("patch <type>").description("Apply ordered operations to the current definition"))
    .requiredOption("--ops <json>", "JSON array of custom field operations, or - for stdin")
    .option("--template-id <id>", "Select the definition for this template ID")
    .option("--if-match <revision>", "Require this revision from a previous read")
    .option("--dry-run", "Preview the resulting definition")
    .action(patchCustomFields);
}
