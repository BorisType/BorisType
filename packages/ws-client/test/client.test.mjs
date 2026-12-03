import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { WshcmApi, WshcmClient } from "../build/index.js";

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

async function fixture(t, handler) {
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
  });
}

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

test("Kestrel v1 requires a matching component and never sends session cookies or retries a lost reply", async (t) => {
  let enabled = false;
  let calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.ok(req.headers.authorization?.startsWith("Basic "));
    res.setHeader("set-cookie", "session=should-not-be-reused");
    if (enabled) res.setHeader("x-boristype-transport", "1");
    if (req.method === "GET") {
      assert.equal(req.url, "/api/boristype/v1/status");
      return res.end(JSON.stringify({ filesRoot: "x-local://data_local/" }));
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
  await assert.rejects(client.initialize(), /install the component/i);
  assert.equal(calls, 0);
  enabled = true;
  await client.initialize();
  assert.equal(await client.callMethod("fixture", "echo", [-7n]), -7n);
  await assert.rejects(client.callMethod("fixture", "lost"), { kind: "network" });
  assert.equal(calls, 2);
});

test("Kestrel files use the direct endpoint before evaluator setup and never retry via RPC", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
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

test("direct exec submits only the installed source digest; missing and lost replies do not trigger a second dispatch", async (t) => {
  const code = '\uFEFFprint("Я👋");\r\nreturn -7;';
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push([req.method, req.url, Buffer.concat(chunks).length]);
    res.setHeader("x-boristype-scripts", "1");
    switch (requests.length) {
      case 1:
        return res.end(JSON.stringify({ ok: true, value: { integer: "-7" }, output: [], outputTruncated: false, error: null }));
      case 2:
        return res.writeHead(404).end();
      default:
        return req.socket.destroy();
    }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  t.after(() => new Promise((done) => server.close(done)));
  const api = new WshcmApi(
    new WshcmClient({
      host: "127.0.0.1",
      port: server.address().port,
      overHttps: false,
      username: "test",
      password: "test",
      transport: "kestrel",
    }).createEvaluator(),
  );
  assert.equal((await api.execute({ code })).value, -7n);
  const missing = code + "\n";
  await assert.rejects(api.execute({ code: missing }), (e) => e.details?.executionStatus === "not_started");
  await assert.rejects(api.execute({ code }), (e) => e.details?.executionStatus === "unknown");
  assert.deepEqual(
    requests,
    [code, missing, code].map((text) => ["POST", "/api/boristype/v1/scripts/" + createHash("sha256").update(text).digest("hex"), 0]),
  );
});
