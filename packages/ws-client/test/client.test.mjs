import { getBundledKestrelIdentity } from "../build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { WshcmApi, WshcmClient, WshcmRequestError } from "../build/index.js";

test("SOAP response preserves UTF-8 characters split across HTTP chunks", { timeout: 5000 }, async (t) => {
  const expected = "  中👋éЯ\n  ";
  const server = createServer(async (request, response) => {
    request.resume();
    response.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
    response.write(
      '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><CallMethodResponse><ResultData><Result VALUE-TYPE="string">',
    );
    for (const byte of Buffer.from(expected, "utf8")) {
      // Write one byte per HTTP chunk, including boundaries inside 2/3/4-byte characters.
      response.write(Buffer.from([byte]));
      await setTimeout(5);
    }
    response.end("</Result></ResultData></CallMethodResponse></soap:Body></soap:Envelope>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = new WshcmClient({
    overHttps: false,
    host: "127.0.0.1",
    port: server.address().port,
    username: "fixture",
    password: "fixture",
    requestTimeout: 2000,
  });
  assert.equal(await client.callMethod("tools", "fixture"), expected);
});

async function fixture(t, handler, transport) {
  const server = createServer((request, response) => {
    request.resume();
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "fixture",
    password: "secret",
    requestTimeout: 300,
    transport,
  });
}

test("both RPC transports reject invalid XML characters before contacting HCM", async (t) => {
  for (const transport of ["soap", "kestrel"]) {
    await t.test(transport, async (t) => {
      let requests = 0;
      const client = await fixture(
        t,
        (_req, res) => {
          requests++;
          res.writeHead(500).end();
        },
        transport,
      );
      for (const call of [
        ["lib\0", "method", []],
        ["lib", "method\ud800", []],
        ["lib", "method", [{ nested: ["text\uffff"] }]],
      ]) {
        await assert.rejects(client.callMethod(...call), /Forbidden XML 1.0 character/);
      }
      assert.equal(requests, 0);
    });
  }
});

test("login and SOAP distinguish HTTP service and authentication failures without response disclosure", async (t) => {
  let status;
  const client = await fixture(t, (_req, res) => {
    res.writeHead(status, { "set-cookie": "private=header" });
    res.end("<html>sensitive upstream diagnostics</html>");
  });
  for (status of [401, 403, 503]) {
    for (const run of [() => client.initialize(), () => client.callMethod("tools", "fixture")]) {
      await assert.rejects(run(), (err) => {
        assert.equal(err.kind, status === 503 ? "http" : "authentication");
        assert.equal(err.statusCode, status);
        assert.doesNotMatch(String(err), /private|sensitive|secret/);
        return true;
      });
    }
  }
});

test("HTTP 500 SOAP fault keeps the native diagnostic", async (t) => {
  const client = await fixture(t, (_req, res) => {
    res.writeHead(500);
    res.end(
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>Server</faultcode><faultstring>Native failure</faultstring></s:Fault></s:Body></s:Envelope>',
    );
  });
  await assert.rejects(client.callMethod("tools", "fixture"), { message: "ERR: (Server) Native failure", name: "WshcmSoapFault" });
});

test("HTTP 500 recognizes HCM's standalone SOAP fault", async (t) => {
  const fault = "<Fault><faultcode>Server</faultcode><faultstring>Internal Server Error</faultstring></Fault>";
  const media = "application/soap+xml; charset=utf-8";
  let reply;
  const client = await fixture(t, (_req, res) => res.writeHead(reply.status, { "content-type": reply.type }).end(reply.xml));
  for (reply of [
    { type: media, xml: fault, status: 500, native: true },
    { type: "text/html", xml: fault, status: 500 },
    { type: media, xml: fault, status: 502 },
    { type: media, xml: `<page>${fault}</page>`, status: 500 },
    { type: media, xml: fault.replace("<Fault>", '<Fault xmlns="urn:app">'), status: 500 },
    { type: media, xml: fault.replace("<faultcode>Server</faultcode>", ""), status: 500 },
  ]) {
    await assert.rejects(
      client.callMethod("tools", "fixture"),
      reply.native
        ? { name: "WshcmSoapFault", message: "ERR: (Server) Internal Server Error" }
        : { kind: "http", message: `HCM returned HTTP ${reply.status}` },
    );
  }
});

test("per-request deadline covers slow streamed login, independent of the next ordinary call", async (t) => {
  const client = await fixture(t, (_req, res) => {
    res.writeHead(200);
    const interval = globalThis.setInterval(() => res.write(" "), 10);
    const end = globalThis.setTimeout(() => res.end('<ResultData><Result VALUE-TYPE="integer">1</Result></ResultData>'), 120);
    res.on("close", () => {
      clearInterval(interval);
      clearTimeout(end);
    });
  });
  await assert.rejects(client.initialize({ timeoutMs: 40 }), { kind: "timeout" });
  assert.equal(await client.callMethod("tools", "fixture"), 1n);
});

test("response lost after its headers is a network failure", { timeout: 2000 }, async (t) => {
  const client = await fixture(t, (_req, res) => {
    res.writeHead(200);
    res.write("<unfinished>");
    globalThis.setTimeout(() => res.destroy(), 10);
  });
  await assert.rejects(client.callMethod("tools", "fixture"), { kind: "network" });
});

test("an HTTP error page with a Fault-like field remains a redacted HTTP error", async (t) => {
  const client = await fixture(t, (_req, res) => {
    res.writeHead(502);
    res.end("<html><Fault><faultstring>private details</faultstring></Fault></html>");
  });
  await assert.rejects(client.callMethod("tools", "fixture"), (err) => {
    assert.equal(err.kind, "http");
    assert.doesNotMatch(err.message, /private/);
    return true;
  });
});

test("reauthentication replaces expired session cookies on the existing client", async (t) => {
  let logins = 0;
  const stale = Promise.withResolvers();
  const client = await fixture(t, (req, res) => {
    if (req.method === "GET") {
      if (req.headers.cookie) {
        res.writeHead(401);
        res.end();
        return;
      }
      logins++;
      res.setHeader("Set-Cookie", `sid=session${logins}; Path=/`);
      res.end();
    } else if (logins === 1) {
      stale.resolve(res);
    } else if (req.headers.cookie !== "sid=session2") {
      res.writeHead(401);
      res.end();
    } else res.end('<ResultData><Result VALUE-TYPE="bool">1</Result></ResultData>');
  });
  await client.initialize();
  const oldCall = client.callMethod("tools", "old");
  const oldResponse = await stale.promise;
  try {
    await client.initialize();
  } finally {
    oldResponse.setHeader("Set-Cookie", "sid=expired");
    oldResponse.end('<ResultData><Result VALUE-TYPE="bool">1</Result></ResultData>');
    await oldCall;
  }
  assert.equal(await client.callMethod("tools", "fixture"), true);
});

test("explicit evaluator initialization uploads the same owned module again", { timeout: 3000 }, async (t) => {
  const uploads = [];
  const client = await fixture(t, (req, res) => {
    let xml = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (xml += chunk));
    req.on("end", () => {
      assert.match(xml, /<MethodName>put_url_text_server<\/MethodName>/);
      uploads.push(xml);
      res.end('<ResultData><Result VALUE-TYPE="bool">1</Result></ResultData>');
    });
  });
  const evaluator = client.createEvaluator();
  await evaluator.initialize();
  await evaluator.initialize();
  assert.equal(uploads.length, 1);
  await evaluator.initialize({ force: true, timeoutMs: 200 });
  assert.deepEqual(uploads, [uploads[0], uploads[0]]);
});

test("HTTP 500 trusts SOAP namespaces on the envelope, body and fault", async (t) => {
  const ns = "http://schemas.xmlsoap.org/soap/envelope/";
  const diagnostic = "<faultcode>Server</faultcode><faultstring>Fixture detail</faultstring>";
  let xml;
  const client = await fixture(t, (_req, res) => {
    res.writeHead(500);
    res.end(xml);
  });
  const cases = [
    ["inherited alias", `<s:Envelope xmlns:s="${ns}" xmlns:f="${ns}"><f:Body><f:Fault>${diagnostic}</f:Fault></f:Body></s:Envelope>`, true],
    [
      "HCM namespace",
      `<Envelope xmlns="http://www.w3.org/2003/05/soap-envelope/"><Body><Fault>${diagnostic}</Fault></Body></Envelope>`,
      true,
    ],
    ["default namespace", `<Envelope xmlns="${ns}"><Body><Fault>${diagnostic}</Fault></Body></Envelope>`, true],
    [
      "alias declared on Fault",
      `<s:Envelope xmlns:s="${ns}"><Body xmlns="${ns}"><f:Fault xmlns:f="${ns}">${diagnostic}</f:Fault></Body></s:Envelope>`,
      true,
    ],
    [
      "application Fault",
      `<s:Envelope xmlns:s="${ns}" xmlns:a="urn:app"><s:Body><a:Fault>${diagnostic}</a:Fault></s:Body></s:Envelope>`,
      false,
    ],
    [
      "rebound Body",
      `<s:Envelope xmlns:s="${ns}"><s:Body xmlns:s="urn:app"><s:Fault xmlns:s="${ns}">${diagnostic}</s:Fault></s:Body></s:Envelope>`,
      false,
    ],
    ["cleared default", `<Envelope xmlns="${ns}"><Body><Fault xmlns="">${diagnostic}</Fault></Body></Envelope>`, false],
    [
      "different SOAP version",
      `<s:Envelope xmlns:s="${ns}"><s:Body><s:Fault xmlns:s="http://www.w3.org/2003/05/soap-envelope">${diagnostic}</s:Fault></s:Body></s:Envelope>`,
      false,
    ],
  ];
  for (const [label, body, isSoap] of cases) {
    await t.test(label, async () => {
      xml = body;
      await assert.rejects(client.callMethod("tools", "fixture"), (error) => {
        if (isSoap) {
          assert.equal(error.name, "WshcmSoapFault");
          assert.equal(error.message, "ERR: (Server) Fixture detail");
        } else {
          assert.equal(error.kind, "http");
          assert.equal(error.statusCode, 500);
          assert.doesNotMatch(error.message, /Fixture detail/);
        }
        return true;
      });
    });
  }
});

test("Kestrel v1 RPC requires a matching component and never sends session cookies or retries a lost reply", async (t) => {
  const identity = await getBundledKestrelIdentity();
  let enabled = false;
  let calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.ok(req.headers.authorization?.startsWith("Basic "));
    res.setHeader("set-cookie", "session=should-not-be-reused");
    if (enabled) res.setHeader("x-boristype-transport", "1");
    if (req.method === "GET") {
      assert.equal(req.url, "/api/boristype/v2/status");
      return res.end(
        JSON.stringify({ filesRoot: "x-local://", ...identity, registration: "startup", restart: "none", loaderApiVersion: 1 }),
      );
    }
    assert.equal(req.url, "/api/spxml/CallMethod");
    assert.equal(req.headers["content-type"], "application/vnd.boristype.call.v1+json");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    calls++;
    if (call.method === "lost") return req.socket.destroy();
    assert.equal(call.args[0]["@_VALUE-TYPE"], "integer");
    res.end(JSON.stringify({ result: { "@_VALUE-TYPE": "integer", "#text": "-7" } }));
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => new Promise((done) => server.close(done)));
  const client = new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "fixture",
    password: "test",
    transport: "kestrel",
  });
  await assert.rejects(client.initialize(), /Unexpected Kestrel status/i);
  assert.equal(calls, 0);
  enabled = true;
  await client.initialize();
  assert.equal(await client.callMethod("fixture", "echo", [-7n]), -7n);
  await assert.rejects(client.callMethod("fixture", "lost"), { kind: "network" });
  assert.equal(calls, 2);
});

test("Kestrel files use the direct endpoint before evaluator setup and never retry via RPC", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/api/boristype/v2/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(
        JSON.stringify({ filesRoot: "x-local://", ...identity, registration: "startup", restart: "none", loaderApiVersion: 1 }),
      );
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks)) });
    if (requests.length === 1) res.setHeader("X-BorisType-Files", "1");
    res.end(JSON.stringify({ apiVersion: 2, created: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    username: "test",
    password: "test",
    overHttps: false,
    transport: "kestrel",
  });
  const files = new WshcmApi(client.createEvaluator()).files;
  const path = "x-local://data_local/project";
  assert.equal((await files.mkdir({ path })).created, true);
  await assert.rejects(files.mkdir({ path }), /direct .NET file API unavailable/i);
  const request = { path: "/api/boristype/v1/files", method: "POST", body: { method: "CreateDirectoryJson", path, options: {} } };
  assert.deepEqual(requests, [request, request]);
});

test("a lost exec reply over the Kestrel admin dispatcher never reruns the local script", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/api/boristype/v2/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(
        JSON.stringify({ filesRoot: "x-local://", ...identity, registration: "startup", restart: "none", loaderApiVersion: 1 }),
      );
    }
    assert.equal(req.url, "/api/spxml/CallMethod");
    assert.equal(req.headers["content-type"], "application/vnd.boristype.call.v1+json");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = JSON.parse(Buffer.concat(chunks));
    calls.push(call.method);
    if (call.method === "execute") {
      assert.match(JSON.stringify(call.args), /new-local-script/);
      return req.socket.destroy();
    }
    res.setHeader("X-BorisType-Transport", "1");
    res.end(JSON.stringify({ result: { "@_VALUE-TYPE": "bool", "#text": "1" } }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const evaluator = new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    transport: "kestrel",
    username: "fixture",
    password: "test",
  }).createEvaluator();
  await assert.rejects(
    new WshcmApi(evaluator).execute({ code: 'return "new-local-script";' }),
    (e) => e.details?.executionStatus === "unknown",
  );
  assert.ok(await evaluator.close());
  assert.deepEqual(calls, ["put_url_text_server", "execute", "drop_self"]);
});

test("concurrent initializations share one node check, and probing a missing node is read-only", async (t) => {
  const identity = await getBundledKestrelIdentity();
  let state = "absent";
  const paths = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url);
    if (state === "absent") return res.writeHead(404).end();
    if (req.url !== "/api/boristype/v2/status") return res.writeHead(500).end();
    await setTimeout(10);
    res.setHeader("X-BorisType-Transport", "1");
    res.end(JSON.stringify({ filesRoot: "x-local://", ...identity, registration: "startup", restart: "none", loaderApiVersion: 1 }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const client = new WshcmClient({
    transport: "kestrel",
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "test",
    password: "test",
  });
  await assert.rejects(client.getTransportStatus(), { statusCode: 404 });
  state = "installed";
  await Promise.all([client.initialize(), client.initialize()]);
  assert.deepEqual(paths, ["/api/boristype/v2/status", "/api/boristype/v1/status", "/api/boristype/v2/status"]);
});

test("a status denial, unavailable node or unrelated HTTP handler never initiates installation or a write", async (t) => {
  let status = 0;
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.writeHead(status).end("unavailable");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const c = new WshcmClient({
    transport: "kestrel",
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "fixture",
    password: "test",
  });
  for (status of [401, 403, 503, 200]) {
    await assert.rejects(
      new WshcmApi(c.createEvaluator()).execute({ code: "return 1;" }),
      (e) => e.details.executionStatus === "not_started",
    );
  }
  assert.deepEqual(paths, Array(4).fill("/api/boristype/v2/status"));
});

test("only an unmarked v2 404 allows read-only legacy status discovery", async (t) => {
  const paths = [];
  const legacy = { filesRoot: "x-local://", version: "2.0.11", buildId: "da4279a2-8858-4277-94a9-79fb87551239" };
  let mode = "legacy";
  const client = await fixture(
    t,
    (req, res) => {
      paths.push(req.url);
      if (mode === "legacy" && req.url === "/api/boristype/v2/status") return res.writeHead(404).end();
      res.setHeader("X-BorisType-Transport", "1");
      if (mode === "marked") return res.writeHead(404).end();
      res.end(JSON.stringify(legacy));
    },
    "kestrel",
  );
  assert.deepEqual(await client.getTransportStatus(), legacy);
  mode = "marked";
  await assert.rejects(client.initialize(), /Unexpected Kestrel status/);
  mode = "malformed";
  await assert.rejects(client.initialize(), /loader status/);
  assert.deepEqual(paths, ["/api/boristype/v2/status", "/api/boristype/v1/status", "/api/boristype/v2/status", "/api/boristype/v2/status"]);
});

test("Kestrel confirms the live release before a write, including after an unacknowledged installation", async (t) => {
  const { runtimeTransport } = await import("./helpers/runtime-transport.mjs");
  const identity = await getBundledKestrelIdentity();
  for (const state of ["active", "lost", "conflict", "busy", "restart_required", "older"]) {
    await t.test(state, async (t) => {
      const runtime = runtimeTransport();
      let stages = 0,
        writes = 0,
        closed = 0;
      const client = await fixture(
        t,
        (req, res) => {
          if (req.url === "/spxml_web/main.htm") return res.end();
          if (req.url === "/api/boristype/v1/objects/apply") {
            writes++;
            res.setHeader("x-boristype-objects", "1");
            return res.end("saved");
          }
          if (!stages) return res.writeHead(404).end();
          res.setHeader("x-boristype-transport", "1");
          res.end(
            JSON.stringify({
              ...identity,
              filesRoot: "x-local://",
              registration: "hot",
              restart: "recommended",
              loaderApiVersion: 1,
              ...(state === "conflict" ? { buildId: "11111111-1111-1111-1111-111111111111" } : {}),
            }),
          );
        },
        "kestrel",
      );
      t.mock.method(WshcmClient.prototype, "createEvaluator", () => ({
        async initialize() {},
        async eval(script) {
          if (script.endsWith("return true;")) return true;
          const i = script.indexOf("// BorisType runtime bootstrap");
          if (i !== -1) return runtime.eval(script.slice(i));
          assert.match(script, /KestrelInstaller/);
          stages++;
          if (state === "lost") throw new WshcmRequestError("network", "lost installer reply");
          return JSON.stringify(
            JSON.stringify({
              status: ["conflict", "older"].includes(state) ? "active" : state,
              installedVersion: state === "older" ? "7.0.0" : identity.version,
              installedBuildId: identity.buildId,
              changed: true,
            }),
          );
        },
        async close() {
          closed++;
          return true;
        },
      }));
      const save = client.applyProjectObject("test", "1", Buffer.from("<test/>"), false);
      const ready = state === "active" || state === "lost";
      if (ready) assert.equal(await save, "saved");
      else
        await assert.rejects(
          save,
          (err) => err.dispatched === false && /restart_required|activation_busy|Conflicting|different/.test(err.message),
        );
      assert.equal(stages, 1);
      assert.equal(closed, 1);
      assert.equal(writes, ready ? 1 : 0);
    });
  }
});
