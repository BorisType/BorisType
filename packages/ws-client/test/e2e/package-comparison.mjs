// Two independent, disposable HCM nodes with the same demo account and all standard catalogs.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WshcmApi, WshcmClient } from "../../build/index.js";

const { WSHCM_HOST: source, WSHCM_SECONDARY: target, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(source && target && source !== target && username && password);
const projectDirectory = await mkdtemp(join(tmpdir(), "bt-inspect-"));
const tag = "pkg" + crypto.randomUUID().replaceAll("-", "");
const config = { username, password, port: 80, overHttps: false };
const active = [];
async function connect(host, transport = "soap") {
  const client = new WshcmClient({ ...config, host, transport });
  const e = client.createEvaluator();
  active.push(e);
  await client.initialize();
  if (transport === "soap") await e.initialize();
  const api = new WshcmApi(e, {}, { projectDirectory, artifactDirectory: join(projectDirectory, host.replaceAll(".", "_"), transport) });
  return { api, eval: async (code) => JSON.parse(await e.eval(code)) };
}
const cleanup = async (node) => {
  if (!node) return;
  for (const type of ["cost_center", "subdivision"]) {
    const count = await node.eval(`var where="for $c in ${type}s where $c/code='${tag}' return $c/Fields('id')";
   var c;for(c in ArraySelectAll(XQuery(where)))DeleteDoc(UrlFromDocID(c.id),true);return EncodeJson(ArrayCount(XQuery(where)));`);
    assert.equal(count, 0);
  }
};
async function create(node, type, name, id = "", parent = "") {
  const created = await node.eval(`var d=OpenNewDoc('x-local://wtv/wtv_${type}.xmd');
 ${id ? "d.BindToDb(DefaultDb,Int('" + id + "'));" : "d.BindToDb(DefaultDb);"}
 d.TopElem.name='${name}'; d.TopElem.code='${tag}';
 ${parent ? "d.TopElem.parent_id=Int('" + parent + "');" : ""}
 d.Save();return EncodeJson(StrInt(d.DocID));`);
  if (id) assert.equal(created, id);
  assert.match(created, /^\d+$/);
  return created;
}
let a, b;
try {
  a = await connect(source);
  b = await connect(target);
  const parent = await create(a, "cost_center", "Omitted");
  const fresh = await create(a, "cost_center", "New", "", parent);
  const same = await create(a, "cost_center", "Same");
  const changed = await create(a, "cost_center", "Source");
  const conflict = await create(a, "cost_center", "Conflict");
  const objectIds = [fresh, same, changed, conflict];
  await create(b, "cost_center", "Same", same);
  await create(b, "cost_center", "Target", changed);
  await create(b, "subdivision", "Wrong type", conflict);
  const file = await a.api.packages.exportPackage({ objectIds, outputPath: "check.zip" });
  const before = await b.api.objects.getById({ id: changed });
  for (const node of [b, await connect(target, "kestrel")]) {
    const preview = await node.api.packages.inspectPackage({ inputPath: file.file.path, compare: true });
    const rows = preview.items.filter((i) => i.kind === "object");
    const lookup = (id) => rows.find((i) => i.id === id).comparison;
    console.log(rows.map((i) => i.comparison));
    assert.equal(lookup(fresh).status, "new");
    assert.ok(lookup(fresh).missingIds.includes(parent));
    assert.equal(lookup(same).status, "same");
    assert.equal(lookup(changed).status, "changed");
    assert.deepEqual(lookup(changed).changedFields, ["name"]);
    assert.equal(lookup(conflict).status, "conflict");
    assert.equal((await node.api.objects.getById({ id: changed })).revision, before.revision);
  }
} finally {
  try {
    await Promise.all([cleanup(a), cleanup(b)]);
  } finally {
    await Promise.allSettled(active.map((e) => e.close()));
    await rm(projectDirectory, { recursive: true, force: true });
  }
}
