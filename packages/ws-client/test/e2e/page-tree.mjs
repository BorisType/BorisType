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
const source = "6873392342463553796";
const code = "bt_tree_" + randomUUID().replaceAll("-", "");
const vertical = "macro_stack_vertical.__service__zones";
const soap = new WshcmClient({ ...config, transport: "soap" });
const direct = new WshcmClient({ ...config, transport: "kestrel" });
const e = soap.createEvaluator();
const k = direct.createEvaluator();
const api = new WshcmApi(e);
const api2 = new WshcmApi(k);
const evaluate = async (script) => JSON.parse(await e.eval(script));
const inventory = () =>
  evaluate(`var ids=[];var x;
for(x in XQuery("for $x in override_web_templates where $x/mode='${code}' return $x/Fields('id')"))ids.push(StrInt(x.id));
for(x in XQuery("for $x in web_modes where $x/code='${code}' return $x/Fields('id')"))ids.push(StrInt(x.id));return EncodeJson(ids);`);
const decimal = (hex) => BigInt(hex).toString();
async function checkTree(id) {
  const a = await api.pageTypes.tree({ id });
  const b = await api2.pageTypes.tree({ id });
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
    assert.ok(!original.blocks.some((b) => b.id === stack.id));
    await evaluate(`var d=OpenDoc(UrlFromDocID(Int('${stack.id}')));if(d.TopElem.mode.Value!='${code}')throw 'Wrong mode';
   d.TopElem.wvars.GetChildByKey('${vertical}').value='[]';d.Save();return EncodeJson(true);`);
    const broken = await api2.pageTypes.tree({ id });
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
