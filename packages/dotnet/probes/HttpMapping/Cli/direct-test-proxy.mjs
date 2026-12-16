import { getBundledKestrelIdentity } from "../../../../ws-client/build/index.js";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

/** Disposable stand acceptance. Only the CLI traffic goes through this loopback proxy. */
export async function directTestProxy({ host, port, overHttps }, routes) {
  const paths = new Set(routes.map((route) => transportPath + "/" + route));
  const calls = [];
  const rejected = [];
  const proxy = createServer((req, res) => {
    const status = req.method === "GET" && req.url === transportPath + "/status";
    if (!status && (req.method !== "POST" || !paths.has(req.url))) {
      rejected.push([req.method, req.url]);
      res.writeHead(404).end();
      return;
    }
    if (!status) calls.push(req.url);
    const upstream = (overHttps ? httpsRequest : httpRequest)(
      {
        hostname: host,
        port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: host + ":" + port },
      },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: proxy.address().port,
    async close() {
      await new Promise((resolve) => proxy.close(resolve));
      assert.deepEqual(rejected, [], "Unexpected CLI transport route");
    },
    verify() {
      assert.deepEqual(new Set(calls), paths, "CLI should exercise every registered direct route");
      return calls.length;
    },
  };
}
