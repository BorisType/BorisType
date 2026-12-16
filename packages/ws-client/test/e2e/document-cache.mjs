// Two exclusive HCM processes connected to one database. Only touches a fresh cost_center.
import { WshcmApi, WshcmClient } from "../../build/index.js";
import assert from "node:assert/strict";
const { WSHCM_HOST: host, WSHCM_PEER: peer, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && peer && host !== peer && username && password);
const sessions = [];
async function open(host, transport) {
  const client = new WshcmClient({ host, port: 80, overHttps: false, username, password, transport });
  const e = client.createEvaluator();
  sessions.push(e);
  await client.initialize();
  if (transport === "soap") await e.initialize();
  return { cache: new WshcmApi(e).cache, run: async (code) => JSON.parse(await e.eval(code)) };
}
try {
  const a = await open(host, "soap"),
    b = await open(peer, "soap"),
    direct = await open(peer, "kestrel");
  const id = await a.run(
    "var d=OpenNewDoc('x-local://wtv/wtv_cost_center.xmd');d.BindToDb(DefaultDb);d.TopElem.name='before';d.Save();return EncodeJson(StrInt(d.DocID));",
  );
  assert.match(id, /^\d+$/);
  const prefix = "var u=UrlFromDocID(Int('" + id + "'));";
  const compare = () =>
    Promise.all(
      [a, b].map((n) =>
        n.run(
          prefix +
            "return EncodeJson([String(GetCachedDoc(u).TopElem.name),String(OpenDoc(u).TopElem.name),String(ArrayFirstElem(XQuery('for $c in cost_centers where $c/id = " +
            id +
            " return $c')).name)]);",
        ),
      ),
    );
  const stale = ["before", "after", "after"],
    fresh = ["after", "after", "after"];
  try {
    for (const server of [a, b]) {
      assert.equal((await server.cache.document({ id, refresh: true })).memory, "missing");
      assert.equal(await server.run(prefix + "return EncodeJson(String(FetchDoc(u).TopElem.name));"), "before");
    }
    await a.run(prefix + "var doc=OpenDoc(u);doc.TopElem.name='after';doc.Save();return EncodeJson(true);");
    assert.deepEqual(await compare(), [stale, stale]);
    await a.run(prefix + "DropXQueryCache(u);return EncodeJson(true);");
    assert.deepEqual(await compare(), [stale, stale]);
    const local = await a.cache.document({ id });
    const remote = await direct.cache.document({ id });
    assert.notEqual(local.node, remote.node);
    assert.equal(local.memory, "different");
    assert.equal(remote.memory, "different");
    await a.run(prefix + "GetCachedDoc(u).SetChanged(true);return EncodeJson(true);");
    assert.equal((await a.cache.document({ id, refresh: true })).status, "not_attempted");
    assert.deepEqual(await compare(), [stale, stale]);
    await a.run(prefix + "GetCachedDoc(u).SetChanged(false);return EncodeJson(true);");
    assert.equal((await a.cache.document({ id, refresh: true })).status, "refreshed");
    assert.deepEqual(await compare(), [fresh, stale]);
    assert.equal((await direct.cache.document({ id, refresh: true })).status, "refreshed");
    assert.deepEqual(await compare(), [fresh, fresh]);
    assert.equal((await direct.cache.document({ id, refresh: true })).status, "unchanged");
    console.log(local.node, remote.node, "verified single-document refresh and scope on SOAP and Kestrel");
  } finally {
    await a.run(prefix + "DeleteDoc(u,true);return EncodeJson(true);");
  }
} finally {
  await Promise.allSettled(sessions.map((e) => e.close()));
}
