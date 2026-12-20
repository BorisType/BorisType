import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { inspectObjectXml, inspectObjectPatchXml } from "../../build/hcm/object-xml.js";
const library = readFileSync(new URL("../../resources/kestrel/release/spxml/objects.bs", import.meta.url), "utf8");

// Exercise the shipped BS preparation function. Stand in for the managed
// read, XML parser, Save and readback boundaries in the in-memory fixtures.
export function objectResponse(req, context) {
  const { id, mode, formUrl, xml } = req;
  const open = () => context.OpenDoc(context.UrlFromDocID(BigInt(id)));
  const call = (name, args) => runInNewContext(library + "\n" + name + "(...args)", { ...context, args });
  if (req.operation === "get_form") {
    const form = context.FetchForm(formUrl);
    return JSON.stringify({ ok: true, formUrl, root: form.TopElem.Name, xml: form.TopElem.Xml });
  }
  if (req.operation === "get_object") {
    const doc = open();
    return JSON.stringify({
      ok: true,
      id,
      root: doc.TopElem.Name,
      formUrl: doc.FormUrl,
      xml: doc.TopElem.Xml,
      schemaXml: context.FetchForm(doc.FormUrl).TopElem.Xml,
    });
  }
  if (mode === "trash")
    return call("BtTrashHttpObject", [
      JSON.stringify({ id, formUrl }),
      context.FetchForm(formUrl).TopElem.Name,
      req.expected.xml,
      req.expected.schemaXml,
    ]);
  const patch = mode === "patch";
  const { root, nodes } = patch ? inspectObjectPatchXml(xml, req) : inspectObjectXml(xml, { formUrl, ...(id ? { id } : {}) });
  if (!patch) {
    const parents = [];
    nodes.forEach((node, i) => {
      node.name = node.path.at(-1) ?? root;
      node.parentIndex = parents[node.path.length - 1] ?? -1;
      parents[node.path.length] = i;
    });
  }
  const result = call("BtPrepareObject", [{ ...req, root, nodes, operation: patch ? "patch_object" : "save_object" }]);
  if (!result.candidate) return JSON.stringify(result);
  let writeStatus = "unknown";
  try {
    result.candidate.Save();
    writeStatus = "saved";
    const doc = context.OpenDoc(context.UrlFromDocID(BigInt(result.id)));
    return JSON.stringify({
      ok: true,
      id: result.id,
      formUrl: doc.FormUrl,
      root,
      xml: doc.TopElem.Xml,
      writeStatus,
      ...(patch ? { changed: true, dryRun: false } : {}),
    });
  } catch (error) {
    return JSON.stringify({
      ok: false,
      id: result.id,
      phase: writeStatus === "saved" ? "readback" : "save",
      writeStatus,
      error: { code: "PlatformError", message: String(error) },
    });
  }
}
