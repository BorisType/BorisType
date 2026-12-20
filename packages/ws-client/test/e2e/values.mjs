import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmClient } from "../../build/index.js";

test("typed execute values on the installed Kestrel generation", { timeout: 120000 }, async (t) => {
  const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
  assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
  const client = new WshcmClient({
    transportInstall: "manual",
    host,
    username,
    password,
    port: Number(process.env.WSHCM_PORT ?? 80),
    overHttps: process.env.WSHCM_HTTPS === "true",
    requestTimeout: 15000,
  });
  const ev = client.createEvaluator();
  const probe = (expression) => ev.eval("return " + expression + ";");
  assert.deepEqual(await probe("[Int('9007199254740993'),Int('-9007199254740993'),Real(42),undefined,null,false]"), [
    9007199254740993n,
    -9007199254740993n,
    42,
    undefined,
    null,
    false,
  ]);
  assert.deepEqual(await probe("[Int('-9223372036854775808'),Int('9223372036854775807')]"), [-(1n << 63n), (1n << 63n) - 1n]);
  assert.equal(await ev.evalExpr("2 + 2"), 4n);
  const text = "  Я中👋\r\n\t\"' & <tag> $&  ";
  assert.equal(await probe(JSON.stringify(text)), text);
  assert.deepEqual(await probe("OpenDocFromStr('<root><n>42</n></root>').TopElem"), { n: "42" });
  assert.match(await probe("OptDate('2025-02-03T04:05:06')"), /^2025-02-03T04:05:06/);
  assert.deepEqual(await probe("[Real('-0.0'),Real('NaN'),Real('Infinity'),Real('-Infinity')]"), [-0, NaN, Infinity, -Infinity]);
  const real = await probe("Real('1.2345678901234567')");
  assert.equal(real, JSON.parse(await probe("EncodeJson(Real('1.2345678901234567'))")));
  t.diagnostic("Native JSON real precision: " + real);
  assert.equal(await probe("tools.get_cur_user_id()==LdsCurUserID"), true);
  await assert.rejects(ev.eval("throw 'owned failure';"), /owned failure/);
});
