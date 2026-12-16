import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Option, type Command } from "commander";
import { withEvaluator } from "./remote";
import { parseBtConfigProperties } from "../../core/pushing/config";
import { WshcmApi, wshcmSchemas, type ObjectLinksResult, type ObjectDataTypesInput, type ObjectTypesInput } from "@boristype/ws-client";
import type { PushCommandOptions } from "../../core/pushing/types";
import { jsonOutput, readJsonOption, readUtf8, withPlatformApi } from "./platform";

type Options = PushCommandOptions & { json?: boolean };
type XmlOptions = Options & { out?: string };
type MutationOptions = Options & { ifMatch?: string };
type XmlResult = { root: string; formUrl: string; xml: string; id?: string; revision?: string };

async function printXml(result: XmlResult, options: XmlOptions) {
  if (options.out === undefined) {
    if (options.json) console.log(jsonOutput(result));
    else process.stdout.write(result.xml);
    return;
  }

  const { xml, ...metadata } = result;
  const path = resolve(options.out);
  const temp = join(dirname(path), ".boristype-" + randomUUID() + ".tmp");
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(xml, "utf8");
    } finally {
      await file.close();
    }
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
  console.log(options.json ? jsonOutput({ ...metadata, path }) : path);
}

function printPage(result: { total: number; offset: number; items: unknown[] }, columns: string[], rows: (string | null | undefined)[][]) {
  console.log(columns.join("\t"));
  for (const row of rows) console.log(row.map((cell) => cell ?? "—").join("\t"));
  console.log(`${result.items.length} of ${result.total} matching entries (offset ${result.offset})`);
}

function printMutation(result: XmlResult & { id: string; writeStatus: string; changed?: boolean; dryRun?: boolean }, options: Options) {
  if (options.json) {
    console.log(jsonOutput(result));
    return;
  }
  const status = result.changed === false ? "no changes" : result.dryRun ? "would change" : result.writeStatus;
  console.log(`${result.root} ${result.id} — ${status}`);
  process.stdout.write(result.xml);
  if (!result.xml.endsWith("\n")) process.stdout.write("\n");
}

export async function editPageCommand(id: string, options: MutationOptions & { change: string }) {
  const input = wshcmSchemas.pageTypes.edit.parse({
    id,
    change: await readJsonOption(options.change, "--change"),
    ifMatch: options.ifMatch,
  });
  const result = await withPlatformApi(options, (api) => api.pageTypes.edit(input));
  if (options.json) console.log(jsonOutput(result));
  else {
    console.log(result.status, result.blockId ?? "", result.verified ? "verified" : "unverified");
    if (result.savedIds.length) console.log("Saved", result.savedIds.join(", "));
    if (result.deletedIds.length) console.log("Deleted", result.deletedIds.join(", "));
    if (result.error) console.error(result.error);
  }
  if (!result.verified) process.exitCode = 1;
}

export async function pageTreeCommand(id: string, options: Options) {
  const args = wshcmSchemas.pageTypes.tree.parse({ id });
  const tree = await withPlatformApi(options, (api) => api.pageTypes.tree(args), "direct");
  if (options.json) return console.log(jsonOutput(tree));
  const blocks = new Map(tree.blocks.map((b) => [b.id, b]));
  const templates = new Map(tree.templates.map((t) => [t.id, t.code]));
  const seen = new Set<string>();
  function print(key: string, indent: string, slot = "") {
    const prefix = indent + slot;
    const block = blocks.get(key);
    if (!block || seen.has(key)) return console.log(prefix + key + (block ? " (repeated)" : " (missing)"));
    seen.add(key);
    const label = block.templateId ? templates.get(block.templateId) : undefined;
    console.log(
      prefix + key + " " + JSON.stringify(label ?? "?") + " [" + (block.templateId ?? "-") + "]" + (block.enabled ? "" : " (disabled)"),
    );
    block.children.forEach((zone, i) => zone.forEach((child) => print(child, indent + "  ", "[" + (i + 1) + "] ")));
  }
  console.log(JSON.stringify(tree.code) + " " + tree.id + " use_fcache=" + tree.useFcache);
  for (const zone of tree.zones) {
    console.log(JSON.stringify(zone.name));
    zone.ids.forEach((key) => print(key, "  "));
  }
  for (const key of blocks.keys()) if (!seen.has(key)) print(key, "unplaced ");
  for (const issue of tree.issues) console.error(issue.kind, issue.id, issue.relatedId ?? issue.path?.join(" -> ") ?? "");
  if (tree.incomplete) console.error("Partial page. Check --json for limits and unreadable IDs.");
}

export async function copyPageTypeCommand(id: string, options: Options & { code: string; name?: string }) {
  const input = wshcmSchemas.pageTypes.copy.parse({ id, code: options.code, name: options.name });
  const result = await withPlatformApi(options, (api) => api.pageTypes.copy(input));
  console.log(options.json ? jsonOutput(result) : result.id);
}

function printLinks(page: ObjectLinksResult, options: Options) {
  if (options.json) return console.log(jsonOutput(page));
  console.log("Scope: " + page.scope.sourceIds.length + " source(s), " + page.scope.fields + " fields");
  for (const link of page.links)
    console.log(`${link.sourceType} ${link.sourceId} / ${link.field} -> ${link.catalog} ${link.targetId} (${link.basis})`);
  for (const match of page.textMatches)
    console.log(match.sourceType + " " + match.sourceId + " / " + JSON.stringify(match.field) + " (text match only)");
  for (const cycle of page.cycles) console.log("Cycle: " + cycle.join(" -> "));
  if (page.incomplete) console.error("Partial result. Check --json for skipped fields and unreadable sources.");
  if (page.nextOffset !== null) console.error("Next page: --offset " + page.nextOffset);
}

export function registerObjectManagement(objects: Command, remoteOptions: (command: Command) => Command) {
  const command = (name: string, description: string) =>
    remoteOptions(objects.command(name).description(description)).option("--json", "Print structured JSON");
  command("diff <id>", "Compare HCM fields to local XML or the same ID on another node")
    .option("--file <path>", "Full XML under this project")
    .option("--against <directory>", "Separate directory containing the other node's btconfig.properties")
    .action(async (id, options) => {
      const input = wshcmSchemas.objects.diff.parse({
        id,
        inputPath: options.file,
        againstNode: options.against !== undefined ? true : undefined,
      });
      const target = options.against !== undefined ? resolve(options.against) : undefined;
      if (target && !parseBtConfigProperties(target).host) throw new Error("--against requires btconfig.properties with a host");
      const result = await withPlatformApi(
        options,
        (api) =>
          target
            ? withEvaluator({}, (other) => api.objects.diff(input, new WshcmApi(other).objects), "directObjectRead", target)
            : api.objects.diff(input),
        "direct",
      );
      if (options.json) return console.log(jsonOutput(result));
      console.log(result.count + " change(s), excluded " + result.excluded.join(", "));
      for (const c of result.changes) console.log(c.kind, JSON.stringify(c.path), JSON.stringify(c.before), "->", JSON.stringify(c.after));
      if (result.formsDiffer) console.error("Forms differ. Compared with primary node field definitions.");
      if (result.truncated) console.error("Output truncated.");
    });
  command("pull <id>", "Write a new project declaration to objects/<type>/<id>.xml").action(async (id, options) => {
    const input = wshcmSchemas.objects.pull.parse({ id });
    const result = await withPlatformApi(options, (api) => api.objects.pull(input), "direct");
    console.log(options.json ? jsonOutput(result) : result.file.path);
  });
  command("references <id>", "List outgoing XMD and template references with field paths")
    .option("--depth <number>", "Levels of outgoing references (1-5, default 1)", Number)
    .option("--max-objects <number>", "Maximum documents to inspect (1-50, default 25)", Number)
    .action(async (id, options) => {
      const args = wshcmSchemas.objects.references.parse({ id, depth: options.depth, maxObjects: options.maxObjects });
      printLinks(await withPlatformApi(options, (api) => api.objects.references(args), "direct"), options);
    });
  command("usages <id>", "Find references in a source list or one catalog page")
    .option("--sources <ids...>", "Inspect 1 to 50 source document IDs")
    .option("--catalog <catalog>", "Inspect a page of this HCM catalog")
    .option("--offset <number>", "Catalog offset, default 0", Number)
    .option("--limit <number>", "Source documents per page (1-50, default 25)", Number)
    .action(async (id, options) => {
      const { sources: sourceIds, catalog, offset, limit } = options;
      const args = wshcmSchemas.objects.usages.parse({ id, sourceIds, catalog, offset, limit });
      printLinks(await withPlatformApi(options, (api) => api.objects.usages(args), "direct"), options);
    });
  const pageOptions = (cmd: Command) =>
    cmd
      .option("--object-type <name>", "Filter by exact document type")
      .option("--offset <count>", "Skip matching entries (default 0)", Number)
      .option("--limit <count>", "Maximum page size (1 to 250, default 100)", Number);
  const ifMatch = (cmd: Command) =>
    cmd.option("--if-match <revision>", "Require the document and form revision returned by objects get --json");
  const xmlInput = (cmd: Command) => cmd.requiredOption("--from <file>", "Read UTF-8 XML from this local file or - for stdin");
  const xmlOutput = (cmd: Command) => cmd.option("--out <path>", "Write UTF-8 XML to a new local file");

  pageOptions(command("types", "List registered document types and catalogs"))
    .addOption(new Option("--kind <kind>", "Filter by registry entry kind").choices(["object", "catalog"]))
    .action(async (options: Options & ObjectTypesInput) => {
      const { offset, limit, kind, objectType } = options;
      const args = wshcmSchemas.objects.listTypes.parse({ offset, limit, kind, objectType });
      const page = await withPlatformApi(options, (api) => api.objects.listTypes(args), "direct");
      if (options.json) return console.log(jsonOutput(page));
      printPage(
        page,
        ["Kind", "Name", "Document type", "Title", "Form URL"],
        page.items.map((item) => [item.kind, item.name, item.kind === "object" ? item.name : item.objectType, item.title, item.formUrl]),
      );
      if (page.sources.registeredCatalogs === "unavailable") console.log("Registered catalogs are unavailable on this node.");
    });

  pageOptions(command("data-types", "List object relation definitions, including both document types"))
    .option("--primary-object-type <name>", "Require this type on the primary side")
    .option("--secondary-object-type <name>", "Require this type on the secondary side")
    .action(async (options: Options & ObjectDataTypesInput) => {
      const { offset, limit, objectType, primaryObjectType, secondaryObjectType } = options;
      const args = wshcmSchemas.objects.listDataTypes.parse({ offset, limit, objectType, primaryObjectType, secondaryObjectType });
      const page = await withPlatformApi(options, (api) => api.objects.listDataTypes(args), "direct");
      if (options.json) return console.log(jsonOutput(page));
      printPage(
        page,
        ["ID", "Code", "Name", "Primary type", "Secondary type"],
        page.items.map((item) => [item.id, item.code, item.name, item.primaryObjectType, item.secondaryObjectType]),
      );
    });

  xmlOutput(command("form <form-url>", "Read the expanded XMD form")).action(async (formUrl: string, options: XmlOptions) => {
    wshcmSchemas.objects.getForm.parse({ formUrl });
    const result = await withPlatformApi(options, (api) => api.objects.getForm({ formUrl }), "direct");
    await printXml(result, options);
  });

  xmlOutput(command("get <id>", "Read the full XML of a document by decimal ID")).action(async (id: string, options: XmlOptions) => {
    wshcmSchemas.objects.get.parse({ id });
    const result = await withPlatformApi(options, (api) => api.objects.getById({ id }), "direct");
    await printXml(result, options);
  });

  command("copy <id>", "Copy a document and print its new decimal ID").action(async (id: string, options: Options) => {
    const input = wshcmSchemas.objects.copy.parse({ id });
    const result = await withPlatformApi(options, (api) => api.objects.copy(input));
    console.log(options.json ? jsonOutput(result) : result.id);
  });

  ifMatch(xmlInput(command("patch <id>", "Merge XML into an existing document, retaining omitted fields")))
    .option("--dry-run", "Preview the resulting document without saving")
    .action(async (id: string, options: MutationOptions & { from: string; dryRun?: boolean }) => {
      wshcmSchemas.objects.get.parse({ id });
      const xml = await readUtf8(options.from);
      const result = await withPlatformApi(
        options,
        (api) => api.objects.patchById({ id, xml, dryRun: options.dryRun, ifMatch: options.ifMatch }),
        "platform",
      );
      printMutation(result, options);
    });

  xmlInput(command("create", "Create a document from a form and XML without an ID"))
    .requiredOption("--form <url>", "Platform XMD form URL")
    .action(async (options: Options & { form: string; from: string }) => {
      const xml = await readUtf8(options.from);
      const result = await withPlatformApi(options, (api) => api.objects.save({ mode: "create", formUrl: options.form, xml }), "platform");
      printMutation(result, options);
    });

  ifMatch(xmlInput(command("replace <id>", "Replace a full document from XML. Omitted values may reset."))).action(
    async (id: string, options: MutationOptions & { from: string }) => {
      wshcmSchemas.objects.get.parse({ id });
      const xml = await readUtf8(options.from);
      const result = await withPlatformApi(options, (api) => api.objects.replaceById({ id, xml, ifMatch: options.ifMatch }), "platform");
      printMutation(result, options);
    },
  );

  ifMatch(command("trash <id>", "Move a document to the WebSoft trash")).action(async (id: string, options: MutationOptions) => {
    wshcmSchemas.objects.get.parse({ id });
    const result = await withPlatformApi(options, (api) => api.objects.trashById({ id, ifMatch: options.ifMatch }), "platform");
    console.log(options.json ? jsonOutput(result) : `Moved object ${result.id} to trash`);
  });
}
