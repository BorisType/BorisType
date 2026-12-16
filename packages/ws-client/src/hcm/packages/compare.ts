import { readFileSync } from "node:fs";
import { z } from "zod";
import { compareDocuments, readForm, documentTree } from "../object-diff.js";
import { objectIdSchema as id } from "../object-id.js";
import { buildScript } from "../load.js";
import { templateZones, vertical, horizontal, tabs, container } from "../template-links.js";
import type { WshcmEvaluator } from "../types.js";
import type { PackageInspectionItem } from "./service.js";

const script = ["object-open", "package-target"]
  .map((name) => readFileSync(new URL("../../../resources/" + name + ".bs", import.meta.url), "utf8"))
  .join("\n");
const target = z.union([
  z.strictObject({ id, status: z.enum(["conflict", "unknown"]) }),
  z.strictObject({ id, status: z.enum(["existing", "new"]), schemaXml: z.string(), xml: z.string() }),
]);
const dependencies = z.strictObject({
  missing: z.array(id).max(50),
  unreadable: z.array(id).max(50),
  missingMode: z.boolean(),
  ambiguousMode: z.boolean(),
});
async function probe(e: WshcmEvaluator, input: object) {
  const wire = e.directObjectRead
    ? await e.directObjectRead("package_target", input)
    : await e.eval(buildScript(script + "\nreturn EncodeJson(BtPackageTarget('${request}'));", { request: JSON.stringify(input) }));
  if (typeof wire !== "string") throw new Error("Invalid target response");
  return JSON.parse(e.directObjectRead ? wire : JSON.parse(wire));
}

export class PackageContents {
  readonly xml = new Map<string, string>();
  readonly pages = new Set<string>();
  readonly visit = (id: string, type: string, xml: string, code: string) => {
    this.xml.set(id, xml);
    if (type === "web_mode" && code) this.pages.add(code);
  };
}

function references(xml: string, root: string, key: string, schemaXml: string) {
  const form = readForm(schemaXml, root);
  const document = documentTree(xml, root, key);
  const ids = new Set<string>();
  let incomplete = false;
  function walk(parent: typeof document, field: typeof form) {
    for (const [name, entries] of parent.children) {
      const meta = field.children.get(name);
      if (!meta) continue;
      for (const child of entries) {
        if (meta.type === "integer" && meta.catalog && child.node.hasText && child.node.integer !== "0") {
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(meta.catalog) && id.safeParse(child.node.integer).success) ids.add(child.node.integer);
          else incomplete = true;
        }
        if (child.children.size) walk(child, meta);
      }
    }
  }
  walk(document, form);
  let mode = "";
  if (root === "override_web_template" || root === "custom_web_template") {
    mode = document.children.get("mode")?.[0].node.text ?? "";
    for (const v of document.children.get("wvars")?.[0].children.get("wvar") ?? []) {
      const name = v.children.get("name")?.[0].node.text;
      if (!name || ![container, vertical, horizontal, tabs].includes(name)) continue;
      const zones = templateZones(name, v.children.get("value")?.[0].node.text ?? "");
      if (!zones) incomplete = true;
      else zones.flat().forEach((k) => ids.add(k));
    }
  }
  return { ids, mode, incomplete };
}

export type PackageComparison = {
  status: "new" | "changed" | "same" | "conflict" | "unknown";
  changedFields?: string[];
  missingIds?: string[];
  missingMode?: string;
  unreadableIds?: string[];
  incomplete: boolean;
};

export async function comparePackagePage(e: WshcmEvaluator, contents: PackageContents, items: PackageInspectionItem[]) {
  for (const item of items) {
    if (item.kind !== "object" || !item.id) continue;
    const key = item.id,
      root = item.type;
    item.comparison = { status: "unknown", incomplete: true };
    if (item.conflict) {
      item.comparison.status = "conflict";
      continue;
    }
    const xml = contents.xml.get(key);
    if (!xml || Buffer.byteLength(xml) > 262144 || !/^[a-z][a-z0-9_]{0,127}$/.test(root)) continue;
    const current = target.parse(await probe(e, { id: key, objectType: root }));
    if (current.id !== key) throw new Error("Target ID mismatch");
    if (!("xml" in current)) {
      item.comparison.status = current.status;
      continue;
    }
    let refs;
    try {
      refs = references(xml, root, key, current.schemaXml);
      const diff = current.status === "new" ? undefined : compareDocuments({ ...current, root }, xml);
      const fields = diff?.changes.slice(0, 12).map((c) => c.path.slice(0, 256));
      item.comparison = {
        status: !diff ? "new" : diff.equal ? "same" : "changed",
        changedFields: fields,
        incomplete: refs.incomplete || !!diff?.truncated || !!diff?.changes.some((c) => c.path.length > 256) || (diff?.count ?? 0) > 12,
      };
    } catch {
      continue;
    }
    const outside = Array.from(refs.ids).filter((k) => !contents.xml.has(k));
    const mode = contents.pages.has(refs.mode) ? "" : refs.mode;
    if (!outside.length && !mode) continue;
    const ids = outside.slice(0, 50);
    const deps = dependencies.parse(await probe(e, { ids, mode: mode.length <= 256 ? mode : "" }));
    item.comparison.missingIds = deps.missing;
    item.comparison.unreadableIds = deps.unreadable;
    if (deps.missingMode) item.comparison.missingMode = mode;
    item.comparison.incomplete ||= outside.length > 50 || mode.length > 256 || deps.ambiguousMode || !!deps.unreadable.length;
  }
}
