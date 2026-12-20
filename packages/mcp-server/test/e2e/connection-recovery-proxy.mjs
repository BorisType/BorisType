import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function readBody(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function describe(req, bytes) {
  const route = /^\/api\/boristype\/builds\/[a-f0-9]{64}\/([a-z/-]+)$/.exec(req.url)?.[1];
  if (!route || /soap/i.test(req.headers["content-type"] ?? "")) return { kind: "forbidden" };
  assert.equal(req.method, ["status", "system/info"].includes(route) ? "GET" : "POST");
  return { kind: route, requestSha256: hash(bytes) };
}

/** Faults are injected only on the private loopback hop; forwarded bodies and credentials are never logged. */
export async function openRecoveryProxy(upstream) {
  assert.equal(upstream.protocol, "http:");
  const exchanges = [];
  const errors = [];
  const proxy = { mode: "offline", next: undefined, exchanges, errors };
  const server = createServer(async (req, res) => {
    try {
      const bytes = await readBody(req);
      const entry = describe(req, bytes);
      exchanges.push(entry);
      if (entry.kind === "forbidden") {
        entry.delivery = "rejected";
        res.writeHead(400).end();
        return;
      }
      if (proxy.mode !== "online") {
        entry.delivery = proxy.mode === "offline" ? "offline" : "authentication";
        res.writeHead(proxy.mode === "offline" ? 503 : proxy.mode).end("proxy-private-error-body");
        return;
      }
      const action = proxy.next?.kind === entry.kind ? proxy.next.action : undefined;
      if (action) proxy.next = undefined;
      entry.delivery = action ?? "forwarded";
      const headers = { ...req.headers, host: upstream.host, connection: "close" };
      const reply = await new Promise((resolve, reject) => {
        const forward = request(new URL(req.url, upstream), { method: req.method, headers }, (reply) => {
          readBody(reply).then((body) => resolve({ body, status: reply.statusCode, headers: reply.headers }), reject);
        });
        res.on("close", () => forward.destroy());
        forward.on("error", reject);
        forward.setTimeout(60_000, () => forward.destroy(new Error("Upstream response timed out")));
        forward.end(bytes);
      });
      entry.upstreamStatus = reply.status;
      entry.responseSha256 = hash(reply.body);
      if (action === "drop-response") {
        res.destroy();
      } else {
        res.writeHead(reply.status, reply.headers).end(reply.body);
      }
    } catch (error) {
      errors.push(error.code ?? error.name);
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return Object.assign(proxy, {
    url: "http://127.0.0.1:" + server.address().port,
    close() {
      return new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  });
}
