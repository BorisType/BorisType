import { SaxesParser } from "saxes";
import { z } from "zod";
import { objectIdSchema as id } from "./object-id.js";
import { inspectObjectPatchXml, objectXmlBytes, type ObjectPatchNode } from "./object-xml.js";

export const diffInput = z
  .strictObject({
    id,
    xml: z.string().min(1).max(objectXmlBytes).optional(),
    inputPath: z.string().min(1).max(4096).optional(),
    againstNode: z.literal(true).optional(),
  })
  .refine((v) => [v.xml, v.inputPath, v.againstNode].filter((x) => x !== undefined).length === 1, "Provide xml, inputPath or againstNode");
type Field = { catalog?: string; type: string; multiple: boolean; key?: string; children: Map<string, Field> };
type Element = { node: ObjectPatchNode; children: Map<string, Element[]> };
type Change = { path: string; kind: "changed" | "added" | "removed" | "order"; before: string | null; after: string | null };

export function readForm(xml: string, root: string) {
  const parser = new SaxesParser();
  // Native XMD method signatures repeat PARAM. Only field metadata is read here.
  parser.on("error", (error) => {
    if (!error.message.endsWith("duplicate attribute: PARAM.")) throw error;
  });
  const stack: Field[] = [];
  let form: Field | undefined;
  parser.on("doctype", () => {
    throw new Error("Unexpected DTD in form");
  });
  parser.on("opentag", ({ name, attributes: a }) => {
    const field: Field = {
      catalog: a["FOREIGN-ARRAY"],
      type: a.TYPE ?? "",
      multiple: a.MULTIPLE === "1" || a.MULTIPLE === "true",
      key: a["PRIMARY-KEY"],
      children: new Map(),
    };
    if (!stack.length) {
      if (name !== root) throw new Error("Form root mismatch");
      form = field;
    } else stack.at(-1)!.children.set(name, field);
    stack.push(field);
  });
  parser.on("closetag", () => stack.pop());
  parser.write(xml).close();
  return form!;
}

export function documentTree(xml: string, root: string, id: string) {
  const parsed = inspectObjectPatchXml(xml, { id });
  if (parsed.root !== root) throw new Error("Document type mismatch");
  const elements: Element[] = [];
  for (const node of parsed.nodes) {
    if (node.mode !== "auto") throw new Error("Compare complete XML without patch directives");
    const element: Element = { node, children: new Map() };
    if (node.parentIndex >= 0) {
      const siblings = elements[node.parentIndex].children;
      if (!siblings.has(node.name)) siblings.set(node.name, []);
      siblings.get(node.name)!.push(element);
    }
    elements.push(element);
  }
  const fields = elements[0].children;
  fields.delete("doc_info");
  fields.delete("id");
  return elements[0];
}

function scalar(node: ObjectPatchNode, field?: Field) {
  const v = node.text;
  if (field?.type === "integer" && node.integer) return node.integer;
  if (field?.type === "date" && node.date) return node.date;
  if (field?.type === "bool" && (v === "true" || v === "false")) return v === "true" ? "1" : "0";
  return v;
}
function group(items: Element[], field: Field | undefined, key: string | undefined) {
  const keyed = new Map<string, Element>();
  for (const [i, item] of items.entries()) {
    let value = String(i + 1);
    if (key) {
      const keys = item.children.get(key);
      if (keys?.length !== 1 || !keys[0].node.hasText || keys[0].node.hasElements) throw new Error("Missing primary key " + key);
      value = scalar(keys[0].node, field?.children.get(key));
      if (keyed.has(value)) throw new Error("Duplicate primary key " + key);
    }
    keyed.set(value, item);
  }
  return keyed;
}

export function compareDocuments(source: { id: string; root: string; xml: string; schemaXml: string }, otherXml: string) {
  const { id, root } = source;
  const form = readForm(source.schemaXml, root);
  const changes: Change[] = [];
  let count = 0,
    bytes = 0,
    truncated = false;
  function record(path: string, before: string | null, after: string | null, order = false) {
    count++;
    if (changes.length >= 256 || bytes >= 160000) {
      truncated = true;
      return;
    }
    function clip(text: string) {
      if (text.length <= 2048) return text;
      truncated = true;
      return text.slice(0, 2048).toWellFormed() + "…";
    }
    const change: Change = {
      path: clip(path),
      kind: order ? "order" : before === null ? "added" : after === null ? "removed" : "changed",
      before: before === null ? null : clip(before),
      after: after === null ? null : clip(after),
    };
    bytes += Buffer.byteLength(JSON.stringify(change));
    if (bytes > 160000) {
      truncated = true;
      return;
    }
    changes.push(change);
  }
  function visit(a: Element | undefined, b: Element | undefined, field: Field | undefined, path: string) {
    if (!a?.children.size && !b?.children.size) {
      const before = a ? scalar(a.node, field) : null;
      const after = b ? scalar(b.node, field) : null;
      if (before !== after) record(path, before, after);
      return;
    }
    if (a?.node.hasText || b?.node.hasText) throw new Error("Mixed XML content at " + path);
    const names = new Set([...(a?.children.keys() ?? []), ...(b?.children.keys() ?? [])]);
    for (const name of names) {
      const child = field?.children.get(name);
      const prefix = path ? path + "/" + name : name;
      const key = child?.multiple ? child.key : undefined;
      const left = group(a?.children.get(name) ?? [], child, key);
      const right = group(b?.children.get(name) ?? [], child, key);
      const multi = child?.multiple || left.size > 1 || right.size > 1;
      if (key) {
        const oldOrder = [...left.keys()].filter((k) => right.has(k));
        const newOrder = [...right.keys()].filter((k) => left.has(k));
        if (oldOrder.some((k, i) => k !== newOrder[i])) record(prefix, JSON.stringify(oldOrder), JSON.stringify(newOrder), true);
      }
      for (const k of new Set([...left.keys(), ...right.keys()])) {
        const suffix = key
          ? "[" + key + "=" + (child?.children.get(key)?.type === "integer" ? k : JSON.stringify(k)) + "]"
          : multi
            ? "[" + k + "]"
            : "";
        visit(left.get(k), right.get(k), child, prefix + suffix);
      }
    }
  }
  visit(documentTree(source.xml, root, id), documentTree(otherXml, root, id), form, "");
  return { id, root, excluded: ["id", "doc_info"], equal: count === 0, count, changes, truncated };
}
