import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "../build/index.js";
import { getBundledKestrelIdentity } from "@boristype/ws-client";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";

async function connect(t, getTransportStatus, getTransportDiagnostics) {
  const server = createServer({
    evaluator: { directFileCall: () => assert.fail("Status reached file endpoint") },
    client: { getTransportStatus, getTransportDiagnostics },
  });
  const client = new Client({ name: "runtime-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(b);
  await client.connect(a);
  return client;
}

const body = (result) => JSON.parse(result.content[0].text);

test("status reports a conflicting Kestrel build and rechecks the next request", async (t) => {
  const expected = await getBundledKestrelIdentity();
  const live = liveTransport(expected);
  let calls = 0;
  const client = await connect(t, async () => (++calls === 1 ? { ...live, buildId: "33333333-3333-4333-8333-333333333333" } : live));
  const status = async () => body(await client.callTool({ name: "wshcm_runtime_status", arguments: {} }));
  const conflict = await status();
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.expected.buildId, expected.buildId);
  assert.deepEqual(await status(), { status: "active", ...live });
  assert.equal(calls, 2);
});

test("diagnostics bypasses status and forwards a bounded request", async (t) => {
  const report = { warmup: "failed", failedLibrary: "xquery.bs" };
  const client = await connect(
    t,
    () => assert.fail("unexpected status"),
    async ({ timeoutMs }) => {
      assert.ok(timeoutMs > 0);
      return report;
    },
  );
  assert.deepEqual(body(await client.callTool({ name: "wshcm_runtime_diagnostics", arguments: {} })), report);
});
