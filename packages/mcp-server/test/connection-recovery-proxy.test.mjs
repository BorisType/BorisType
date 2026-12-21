import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { openRecoveryProxy } from "./e2e/connection-recovery-proxy.mjs";

const base = "/api/boristype/builds/" + "1".repeat(64) + "/";
const business = JSON.stringify({ code: "return 2;" });

test("recovery proxy blocks offline traffic and drops only the selected upstream response", async (t) => {
  const requests = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push({ path: req.url, body });
    res.setHeader("set-cookie", "session=fixture-cookie");
    res.end(body || "login");
  });
  t.after(() => upstream.close());
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const proxy = await openRecoveryProxy(new URL("http://127.0.0.1:" + upstream.address().port));
  t.after(() => proxy.close());
  const get = () => fetch(proxy.url + base + "status");
  const post = (body) => fetch(proxy.url + base + "execute", { method: "POST", body });

  assert.equal((await get()).status, 503);
  assert.deepEqual(requests, []);
  proxy.mode = 401;
  assert.equal((await get()).status, 401);
  assert.deepEqual(requests, []);
  proxy.mode = "online";
  assert.equal((await get()).headers.get("set-cookie"), "session=fixture-cookie");
  for (const path of ["/api/spxml/CallMethod", "/spxml_web/main.htm", base + "execute"]) {
    assert.equal((await fetch(proxy.url + path, { method: "POST", headers: { "content-type": "application/soap+xml" } })).status, 400);
  }
  proxy.next = { kind: "execute", action: "drop-response" };
  await assert.rejects(post(business));
  assert.equal(await (await post(business)).text(), business);
  assert.deepEqual(
    requests.map(({ body }) => body),
    ["", business, business],
  );
  assert.deepEqual(
    proxy.exchanges.map((e) => e.delivery),
    ["offline", "authentication", "forwarded", "rejected", "rejected", "rejected", "drop-response", "forwarded"],
  );
  assert.deepEqual(proxy.errors, []);
});
