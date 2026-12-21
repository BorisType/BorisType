import assert from "node:assert/strict";
import { createServer } from "node:http";
import { liveTransport } from "../../ws-client/test/helpers/kestrel.mjs";
import { getBundledKestrelIdentity } from "../../ws-client/build/hcm/runtime/kestrel.js";

const identity = await getBundledKestrelIdentity();
const root = "/api/boristype/builds/" + identity.transportId + "/";
const markers = { files: "Files", "objects/read": "Object-Read", "objects/apply": "Objects" };
export function kestrelServer(handle) {
  return createServer(async (req, res) => {
    assert.ok(req.url.startsWith(root), req.url);
    const route = req.url.slice(root.length);
    if (route === "status") {
      assert.equal(req.method, "GET");
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity)));
    }
    assert.equal(req.method, "POST");
    assert.match(req.headers["content-type"], /^application\/json/);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = handle(JSON.parse(Buffer.concat(chunks).toString("utf8")), route, res);
    if (reply === undefined) return res.destroy();
    res.setHeader("X-BorisType-" + (markers[route] ?? "Platform"), "1");
    res.end(JSON.stringify(reply));
  });
}
