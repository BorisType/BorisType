// Run on an exclusive, freshly restarted HCM node with this generation installed.
import assert from "node:assert/strict";
import { getBundledKestrelIdentity } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD for the disposable node");
const https = process.env.WSHCM_HTTPS === "true";
const port = Number(process.env.WSHCM_PORT || (https ? 443 : 80));
const { transportId } = await getBundledKestrelIdentity();
const base = `${https ? "https" : "http"}://${host}:${port}/api/boristype/builds/${transportId}/`;

// Send directly: an SDK status check would warm the generation before the first burst.
async function post(route, input) {
  const response = await fetch(base + route, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64"),
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200, `${route} HTTP ${response.status}, warmup=${response.headers.get("x-boristype-warmup")}`);
  return response.json();
}

async function execute(n) {
  const result = await post("execute", { code: `return ${n};` });
  assert.deepEqual(result, { ok: true, value: { integer: String(n) } });
}
async function query(n) {
  const result = await post("xquery", { query: `sql:SELECT ${n} AS answer`, maxRows: 1 });
  assert.deepEqual(result.rows, [{ entries: [[JSON.stringify("answer"), { integer: String(n) }]] }]);
}
async function registry() {
  const page = await post("objects/read", {
    operation: "list_data_types",
    limit: 1,
    offset: 0,
    objectType: "",
    primaryObjectType: "",
    secondaryObjectType: "",
  });
  assert.equal(page.ok, true, "list_data_types failed inside a successful HTTP response");
  assert.ok(Array.isArray(page.items));
}

for (let wave = 0; wave < 10; wave++) {
  const jobs = [execute, query, registry, execute, query, registry, execute, query];
  await Promise.all(jobs.map((fn, i) => fn(1000 + wave * jobs.length + i)));
}
// In the original failure the first calls often succeeded and later lookups failed.
await execute(2001);
await query(2002);
await registry();
console.log("PASS: 80 concurrent and 3 sequential requests", transportId);
