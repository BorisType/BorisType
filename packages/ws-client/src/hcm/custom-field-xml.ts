import { basename, dirname, resolve } from "node:path";
import { XMLBuilder } from "fast-xml-parser";
import type { CustomFieldDefinitions } from "./custom-fields.js";
import { inspectObjectXml } from "./object-xml.js";

// Use the registry's XML vocabulary, but expose only properties supported by the definition editor.
type Properties = Record<string, [property: string, kind?: "boolean" | "nullable" | "options" | "conditions" | "values"]>;
const sheet: Properties = {
  id: ["id"],
  title: ["title"],
  user_access_role: ["accessRole", "nullable"],
  user_group_id: ["accessGroupId", "nullable"],
};
const field: Properties = {
  name: ["name"],
  title: ["title"],
  type: ["type"],
  is_required: ["required", "boolean"],
  disp_web: ["showOnPortal", "boolean"],
  sheet_id: ["pageId", "nullable"],
  catalog: ["catalog", "nullable"],
  entries: ["options", "options"],
  xquery_qual: ["catalogFilter", "nullable"],
  condition_eval: ["validationCondition", "nullable"],
  comment: ["comment", "nullable"],
  default_value_eval: ["defaultValueFormula", "nullable"],
  width: ["width", "nullable"],
  height: ["height", "nullable"],
  class: ["visualClass", "nullable"],
  max_chars: ["maxChars", "nullable"],
  view: ["visibilityConditions", "conditions"],
};
const condition: Properties = {
  field: ["field"],
  top_elem: ["topElement"],
  title: ["title"],
  value: ["value"],
  type: ["type"],
  option_type: ["operator"],
  is_custom_field: ["isCustomField", "boolean"],
  and_or: ["join"],
  is_multiple: ["isMultiple", "boolean"],
  value_multiple: ["values", "values"],
  bracket: ["bracket"],
};

/** Map the same XML vocabulary in the deployed BorisScript reader. Prefix keys for BtPatchLookup. */
export function customFieldStartupSchema() {
  const table = (properties: Properties) =>
    Object.fromEntries(Object.entries(properties).map(([tag, [name, kind]]) => ["$" + tag, [name, kind ?? "text"]]));
  return { sheet: table(sheet), field: table(field), condition: table(condition) };
}

interface Element {
  tag: string;
  text: string;
  children: Element[];
}

function scalar(node: Element) {
  if (node.children.length) throw new Error(`Expected text in <${node.tag}>`);
  return node.text;
}

function children(node: Element, ...allowed: string[]) {
  if (/[^ \t\r\n]/.test(node.text)) throw new Error(`Unexpected text in <${node.tag}>`);
  for (const child of node.children) if (!allowed.includes(child.tag)) throw new Error(`Unexpected <${child.tag}> in <${node.tag}>`);
  return node.children;
}

function single(node: Element, tag: string) {
  const rows = children(node, tag);
  if (rows.length !== 1) throw new Error(`Expected one <${tag}> in <${node.tag}>`);
  return rows[0];
}

function properties(node: Element, mapping: Properties) {
  const set: Record<string, unknown> = {};
  for (const child of children(node, ...Object.keys(mapping))) {
    const [key, kind] = mapping[child.tag];
    if (kind === "values") {
      const values = (set[key] ??= []) as string[];
      values.push(scalar(child));
      continue;
    }
    if (Object.hasOwn(set, key)) throw new Error(`Duplicate <${child.tag}> in <${node.tag}>`);
    if (kind === "options") set[key] = children(child, "entry").map((entry) => scalar(single(entry, "value")));
    else if (kind === "conditions") set[key] = children(single(child, "conditions"), "condition").map((row) => properties(row, condition));
    else {
      const value = scalar(child);
      if (kind === "boolean") {
        if (value !== "true" && value !== "false") throw new Error(`Expected true or false in <${child.tag}>`);
        set[key] = value === "true";
      } else set[key] = kind === "nullable" && value === "" ? null : value;
    }
  }
  return set;
}

export function decodeCustomFieldXml(filename: string, xml: string) {
  const dir = dirname(resolve(filename));
  const objectType = basename(dir);
  if (basename(dirname(dir)) !== "custom-fields" || !filename.endsWith(".xml"))
    throw new Error("Expected custom-fields/<type>/common.xml or custom-fields/<owner>/<ID>.xml");
  const key = basename(filename, ".xml");
  const scope = key === "common" ? { objectType } : { objectType, templateId: key };
  const doc = inspectObjectXml(xml, { id: scope.templateId, allowIgnore: true });
  if (doc.root !== objectType || doc.formUrl !== undefined) throw new Error(`Expected <${objectType}> without attributes`);
  if (doc.ignored) return { scope, operations: [], ignored: true as const };

  // inspectObjectXml returns nodes in document order with a root-relative path.
  const stack: Element[] = [];
  for (const node of doc.nodes) {
    const depth = node.path.length;
    const entry: Element = { tag: node.path.at(-1) ?? doc.root, text: node.text, children: [] };
    if (depth) stack[depth - 1].children.push(entry);
    stack[depth] = entry;
  }
  const groups = new Map<string, Element>();
  for (const group of children(stack[0], "id", "fields", "sheets")) {
    if (groups.has(group.tag)) throw new Error("Duplicate <" + group.tag + ">");
    if (group.tag === "id" && scalar(group) !== scope.templateId) throw new Error("Expected the exact template ID");
    groups.set(group.tag, group);
  }
  const operations = [];
  for (const [group, tag, identity, op, mapping] of [
    ["sheets", "sheet", "id", "upsertPage", sheet],
    ["fields", "field", "name", "upsertField", field],
  ] as const) {
    const list = groups.get(group);
    if (!list) continue;
    const seen = new Set<string>();
    for (const item of children(list, tag)) {
      const set = properties(item, mapping);
      const value = set[identity];
      if (typeof value !== "string" || !value.trim()) throw new Error(`Missing <${identity}> in <${tag}>`);
      if (seen.has(value)) throw new Error(`Duplicate ${tag} ${identity}: ${value}`);
      seen.add(value);
      delete set[identity];
      operations.push({ op, [identity]: value, set });
    }
  }
  if (!operations.length) throw new Error("Expected at least one field or page in the custom field declaration");
  return { scope, operations };
}

function serialize(record: Record<string, unknown>, mapping: Properties) {
  const result: Record<string, unknown> = {};
  for (const [tag, [property, kind]] of Object.entries(mapping)) {
    const value = record[property];
    if (value === undefined) continue;
    if (kind === "options") result[tag] = { entry: (value as string[]).map((value) => ({ value })) };
    else if (kind === "conditions")
      result[tag] = { conditions: { condition: (value as Record<string, unknown>[]).map((row) => serialize(row, condition)) } };
    else result[tag] = value ?? "";
  }
  return result;
}

export function encodeCustomFieldXml(definition: CustomFieldDefinitions): string {
  const { objectType, templateId } = definition.scope;
  if (!definition.exists || !(definition.fields.length || definition.pages.length))
    throw new Error("There are no configured fields or pages to pull for this scope");
  const root = {
    ...(templateId && { id: templateId }),
    sheets: { sheet: definition.pages.map((p) => serialize(p, sheet)) },
    fields: { field: definition.fields.map((f) => serialize(f, field)) },
  };
  const builder = new XMLBuilder({ format: true, indentBy: "  ", suppressEmptyNode: true });
  return builder.build({ [objectType]: root }).replaceAll("\r", "&#13;");
}
