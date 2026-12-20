// Opt-in integration test. Requires an exclusive disposable node with the stock default_std_20203 stack.
import { WshcmClient, WshcmApi } from "../../build/index.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password);
const config = { host, port: 80, overHttps: false, username, password };
const cookies = new Map();
const portal = async (action) => {
  const res = await fetch("http://" + process.env.WSHCM_HOST + "/lpapi.html", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(process.env.WSHCM_USERNAME + ":" + process.env.WSHCM_PASSWORD).toString("base64"),
      cookie: [...cookies].map(([k, v]) => k + "=" + v).join("; "),
    },
    body: new URLSearchParams({ action: JSON.stringify(action) }),
  });
  for (const set of res.headers.getSetCookie()) {
    const kv = set.split(";")[0],
      p = kv.indexOf("=");
    cookies.set(kv.slice(0, p), kv.slice(p + 1));
  }
  const j = JSON.parse(await res.text(), (k, v, c) => (typeof v === "number" && !Number.isSafeInteger(v) ? c.source : v));
  if (j.error) throw Error("LPAPI " + j.error + " " + String(j.error_text).slice(0, 120));
  return j;
};
const editor = async (id) => {
  const { session_token } = await portal({ action: "init_step_1" });
  return portal({ action: "get_web_mode", web_mode_id: id, session_token });
};
async function rendered(id, query = "", node = host) {
  const url = "http://" + node + "/_wt/" + code;
  const headers = { Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64") };
  const res = await fetch(url + query, { headers });
  assert.equal(res.status, 200);
  let html = await res.text();
  if (html.includes('id="deferred"')) {
    assert.ok(html.includes("stepto=" + id));
    const content = await fetch(url, { method: "POST", headers, body: new URLSearchParams({ stepto: id }) });
    assert.equal(content.status, 200);
    html += await content.text();
  }
  return html;
}
// Optional peer must be a separate HCM process, with its own files and the same database.
const peer = process.env.WSHCM_PEER;
async function reconcile(id, marker, expected) {
  if (!peer) return;
  const other = new WshcmClient({ ...config, host: peer, transport: "kestrel", transportInstall: "manual" });
  const client = other.createEvaluator();
  try {
    await other.initialize();
    const { cache } = new WshcmApi(client);
    const local = await directApi.cache.page({ id });
    const remote = await cache.page({ id });
    assert.notEqual(local.node, remote.node);
    assert.equal(remote.entries.length, 1);
    const { cacheId, siteId, locale, memory } = remote.entries[0];
    assert.equal(memory, "different");
    assert.equal(local.entries[0].cacheId, cacheId);
    assert.equal(local.entries[0].memory, "same");
    assert.equal((await rendered(id, "", peer)).includes(marker), !expected);
    assert.equal((await cache.page({ id, evict: id })).status, "not_attempted");
    const evicted = await cache.page({ id, evict: cacheId });
    assert.equal(evicted.status, "evicted", JSON.stringify(evicted));
    assert.equal(evicted.entries[0].memory, "missing");
    assert.equal((await rendered(id, "", peer)).includes(marker), expected);
    assert.equal((await cache.page({ id, evict: cacheId })).status, "unchanged");
    assert.deepEqual(await directApi.cache.page({ id }), local);
    console.log("Verified main", local.node, remote.node, siteId, locale, "kestrel");
  } finally {
    await client.close();
  }
}
async function exercise(id, page, stack) {
  const textId = "6561728362502425936";
  const marker = "OWT_PROBE_" + code;
  const raw = async (key) => evaluate("return EncodeJson(OpenDoc(UrlFromDocID(Int('" + key + "'))).TopElem.Xml);");
  const sharedBefore = await raw(textId);
  const set = (value) => [{ name: "block_text.rtf_text", value }];
  const change = async (client, edit) => {
    const result = await client.pageTypes.edit({ id, change: edit });
    assert.ok(result.verified, JSON.stringify(result));
    return result.blockId;
  };
  assert.ok(!(await rendered(id, "?fcache=1")).includes(marker));
  assert.ok(!(await rendered(id)).includes(marker));
  if (peer) assert.ok(!(await rendered(id, "", peer)).includes(marker));
  const blockId = await change(api, { action: "insert", templateId: textId, parentId: stack.id, position: 2, settings: set(marker) });
  const after = await checkTree(id);
  assert.equal(after.blocks.find((b) => b.id === stack.id).children[0][1], blockId);
  const move = { action: "move", blockId, parentId: stack.id, position: 1 };
  const conflict = await directApi.pageTypes.edit({ id, change: { action: "insert", parentId: stack.id, templateId: textId } }, page);
  assert.equal(conflict.status, "not_attempted");
  assert.match(conflict.error, /revision/);
  assert.ok((await rendered(id, "?lpe_preview=1")).includes(marker));
  assert.ok(!(await rendered(id)).includes(marker));
  assert.ok((await rendered(id, "?fcache=1")).includes(marker));
  assert.ok((await rendered(id)).includes(marker));
  await reconcile(id, marker, true);
  assert.equal(await change(directApi, move), blockId);
  assert.equal((await checkTree(id)).blocks.find((b) => b.id === stack.id).children[0][0], blockId);
  const updated = "EDITED_" + marker;
  await change(directApi, { action: "update", blockId, settings: set(updated) });
  assert.ok((await rendered(id, "?lpe_preview=1")).includes(updated));
  await change(api, { action: "remove", blockId });
  assert.ok(!(await rendered(id, "?fcache=1")).includes(marker));
  assert.ok(!(await rendered(id)).includes(marker));
  await reconcile(id, marker, false);
  const group = await change(directApi, { action: "insert", parentId: stack.id, templateId: stack.templateId });
  const nested = await change(api, { action: "insert", parentId: group, templateId: textId, settings: set(marker) });
  await change(directApi, { action: "remove", blockId: group, subtree: true });
  const last = await checkTree(id);
  assert.ok(!last.blocks.some((b) => [blockId, nested, group].includes(b.id)));
  assert.equal(last.blocks.length, page.blocks.length);
  assert.equal(await raw(textId), sharedBefore);
  console.log("Verified insert, conflict, move, update, delete, subtree, deferred main and fcache.");
}
const source = "6873392342463553796";
const code = "bt_tree_" + randomUUID().replaceAll("-", "");
const vertical = "macro_stack_vertical.__service__zones";
const soap = new WshcmClient({ ...config, transport: "soap" });
const direct = new WshcmClient({ ...config, transport: "kestrel", transportInstall: "manual" });
const e = soap.createEvaluator();
const k = direct.createEvaluator();
const api = new WshcmApi(e);
const directApi = new WshcmApi(k);
const evaluate = async (script) => JSON.parse(await e.eval(script));
const inventory = () =>
  evaluate(`var ids=[];var x;
for(x in XQuery("for $x in override_web_templates where $x/mode='${code}' return $x/Fields('id')"))ids.push(StrInt(x.id));
for(x in XQuery("for $x in web_modes where $x/code='${code}' return $x/Fields('id')"))ids.push(StrInt(x.id));return EncodeJson(ids);`);
const decimal = (hex) => BigInt(hex).toString();
async function checkTree(id) {
  const a = await api.pageTypes.tree({ id });
  const b = await directApi.pageTypes.tree({ id });
  assert.deepEqual(a, b);
  assert.ok(!a.incomplete);
  assert.deepEqual(a.issues, []);
  const page = await editor(id);
  const root = page.zones.find((z) => z.name === "main").templates[0];
  const block = a.blocks.find((x) => x.id === decimal(root.override_template_id));
  assert.equal(block.templateId, decimal(root.id));
  assert.deepEqual(a.zones, [{ name: "main", ids: [block.id] }]);
  const order = JSON.parse(root.params.find((p) => p.name === vertical).value).map(decimal);
  assert.deepEqual(block.children, [order]);
  assert.deepEqual(order.toSorted(), root.templates.map((x) => decimal(x.override_template_id)).sort());
  assert.ok(order.length > 1);
  return a;
}
try {
  await soap.initialize();
  await e.initialize();
  await direct.initialize();
  const original = await checkTree(source);
  assert.deepEqual(await inventory(), []);
  try {
    const { id } = await api.pageTypes.copy({ id: source, code });
    const page = await checkTree(id);
    const stack = page.blocks.find((b) => !b.parentId);
    const childId = stack.children[0][0];
    await exercise(id, page, stack);
    assert.ok(!original.blocks.some((b) => b.id === stack.id));
    await evaluate(`var d=OpenDoc(UrlFromDocID(Int('${stack.id}')));if(d.TopElem.mode.Value!='${code}')throw 'Wrong mode';
   d.TopElem.wvars.GetChildByKey('${vertical}').value='[]';d.Save();return EncodeJson(true);`);
    const broken = await directApi.pageTypes.tree({ id });
    for (const kind of ["not_in_zone", "unreachable"]) assert.ok(broken.issues.some((i) => i.id === childId && i.kind === kind));
    assert.deepEqual(await api.pageTypes.tree({ id: source }), original);
    console.log("Confirmed editor, ordered stack, shared templates and missing zone membership", page.blocks.length);
  } finally {
    for (const id of await inventory()) {
      assert.match(id, /^\d+$/);
      await evaluate(`DeleteDoc(UrlFromDocID(Int('${id}')),true);return EncodeJson(true);`);
    }
    assert.deepEqual(await inventory(), []);
  }
} finally {
  await e.close();
  await k.close();
}
