// Optional on a disposable node. Pass the roots of trusted, already built checkouts using loader v3.
// This supplies an SDK evaluator to createServer. The stdio launcher is exercised separately.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

test("MCP clients with different v3 transports share one Kestrel node", async (t) => {
  const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
  assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
  const options = {
    host,
    username,
    password,
    port: Number(process.env.WSHCM_PORT || 80),
    overHttps: process.env.WSHCM_HTTPS === "true",
    transport: "kestrel",
  };
  const roots = [fileURLToPath(new URL("../../../../", import.meta.url)), ...process.argv.slice(2)];
  assert.ok(roots.length > 1, "Pass at least one other checkout using loader v3");
  const clients = [];
  for (const root of roots) {
    const entry = (pkg) => pathToFileURL(resolve(root, "packages", pkg, "build/index.js")).href;
    const { WshcmClient, getBundledKestrelIdentity } = await import(entry("ws-client"));
    const { createServer } = await import(entry("mcp-server"));
    const client = new WshcmClient(options);
    await client.initialize();
    const evaluator = client.createEvaluator();
    const server = createServer({ evaluator });
    const mcp = new Client({ name: "kestrel-compat", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    t.after(async () => {
      await mcp.close();
      await server.close();
      await evaluator.close();
    });
    await server.connect(b);
    await mcp.connect(a);
    const identity = await getBundledKestrelIdentity();
    assert.equal((await client.getTransportStatus()).runtime.loader.active, 3);
    const version = identity.transportId;
    assert.match(version, /^[a-f0-9]{64}$/);
    clients.push({ mcp, version });
  }
  assert.ok(new Set(clients.map((c) => c.version)).size > 1, "Expected distinct transport releases");
  for (const [name, args, pattern] of [
    ["wshcm_get_system_info", {}, /"hcmVersion"/],
    ["wshcm_xquery", { query: "sql:SELECT 42 AS answer" }, /"answer"\s*:\s*"?42/],
    // A concurrent first use can succeed yet leave the next call without BtQueryJson.
    ["wshcm_xquery", { query: "sql:SELECT 43 AS answer" }, /"answer"\s*:\s*"?43/],
    ["wshcm_execute", { code: "return 6 * 7;" }, /"value"\s*:\s*"?42/],
  ]) {
    await Promise.all(
      clients.map(async ({ mcp, version }) => {
        const result = await mcp.callTool({ name, arguments: args });
        assert.notEqual(result.isError, true, version + " " + name + " " + result.content[0].text);
        assert.match(result.content[0].text, pattern);
        t.diagnostic(version + " " + name + " OK");
      }),
    );
  }
});
