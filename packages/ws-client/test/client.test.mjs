import { InstallerSoap } from "../build/installer-soap.js";
import { liveTransport, installerFixture } from "./helpers/kestrel.mjs";
import { getBundledKestrelIdentity } from "../build/hcm/runtime/kestrel.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { WshcmApi, WshcmClient, WshcmRequestError } from "../build/index.js";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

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
  const client = new InstallerSoap({
    overHttps: false,
    host: "127.0.0.1",
    port: server.address().port,
    username: "fixture",
    password: "fixture",
    requestTimeout: 2000,
    transport: "soap",
  });
  assert.equal(await client.callMethod("tools", "fixture"), expected);
});

async function fixture(t, handler, transport = "soap") {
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
  return new (transport === "soap" ? InstallerSoap : WshcmClient)({
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "fixture",
    password: "secret",
    requestTimeout: 300,
    transport,
  });
}

test("installer calls reject invalid XML characters before contacting HCM", async (t) => {
  for (const transport of ["soap"]) {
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
    const end = globalThis.setTimeout(
      () =>
        res.end(
          '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body><CallMethodResponse><ResultData><Result VALUE-TYPE="integer">1</Result></ResultData></CallMethodResponse></s:Body></s:Envelope>',
        ),
      120,
    );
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
    } else
      res.end(
        '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body><CallMethodResponse><ResultData><Result VALUE-TYPE="bool">1</Result></ResultData></CallMethodResponse></s:Body></s:Envelope>',
      );
  });
  await client.initialize();
  const oldCall = client.callMethod("tools", "old");
  const oldResponse = await stale.promise;
  try {
    await client.initialize();
  } finally {
    oldResponse.setHeader("Set-Cookie", "sid=expired");
    oldResponse.end(
      '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body><CallMethodResponse><ResultData><Result VALUE-TYPE="bool">1</Result></ResultData></CallMethodResponse></s:Body></s:Envelope>',
    );
    await oldCall;
  }
  assert.equal(await client.callMethod("tools", "fixture"), true);
});

test("Kestrel is the only SDK transport and there is no public SOAP operation", () => {
  const config = { host: "127.0.0.1", port: 80, overHttps: false, username: "u", password: "p" };
  for (const transport of ["soap", "unknown", null]) assert.throws(() => new WshcmClient({ ...config, transport }), /Kestrel/);
  const client = new WshcmClient(config);
  assert.equal(client.callMethod, undefined);
  assert.equal(client.createEvaluator().moduleUrl, undefined);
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

test("Direct execution requires a matching component and never sends session cookies or retries a lost reply", async (t) => {
  const identity = await getBundledKestrelIdentity();
  let enabled = false;
  let calls = 0;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.cookie, undefined);
    assert.ok(req.headers.authorization?.startsWith("Basic "));
    res.setHeader("set-cookie", "session=should-not-be-reused");
    if (enabled) res.setHeader("x-boristype-transport", "1");
    if (req.method === "GET") {
      assert.equal(req.url, transportPath + "/status");
      return res.end(JSON.stringify(liveTransport(identity)));
    }
    assert.equal(req.url, transportPath + "/execute");
    assert.equal(req.headers["content-type"], "application/json");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    calls++;
    if (call.code === "return 0;") return req.socket.destroy();
    assert.deepEqual(call, { code: "return -7;" });
    res.setHeader("X-BorisType-Platform", "1");
    res.end(JSON.stringify({ ok: true, value: { integer: "-7" } }));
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
  const e = client.createEvaluator();
  assert.equal(await e.eval("return -7;"), -7n);
  await assert.rejects(e.eval("return 0;"), (err) => err.cause.kind === "network");
  assert.equal(calls, 2);
});

test("default Kestrel files use the direct endpoint before evaluator setup and never retry via RPC", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === transportPath + "/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity)));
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
  });
  const files = new WshcmApi(client.createEvaluator()).files;
  const path = "x-local://data_local/project";
  assert.equal((await files.mkdir({ path })).created, true);
  await assert.rejects(files.mkdir({ path }), /direct .NET file API unavailable/i);
  const request = { path: transportPath + "/files", method: "POST", body: { method: "CreateDirectoryJson", path, options: {} } };
  assert.deepEqual(requests, [request, request]);
});

test("a lost exec reply over the Kestrel admin dispatcher never reruns the local script", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.url === transportPath + "/status") {
      res.setHeader("X-BorisType-Transport", "1");
      return res.end(JSON.stringify(liveTransport(identity)));
    }
    assert.equal(req.url, transportPath + "/execute");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks)));
    req.socket.destroy();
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
  assert.deepEqual(calls, [{ code: 'return "new-local-script";' }]);
});

test("concurrent initializations share one node check, and probing a missing node is read-only", async (t) => {
  const identity = await getBundledKestrelIdentity();
  let state = "absent";
  const paths = [];
  const server = createServer(async (req, res) => {
    paths.push(req.url);
    if (state === "absent") return res.writeHead(404).end();
    if (req.url !== transportPath + "/status") return res.writeHead(500).end();
    await setTimeout(10);
    res.setHeader("X-BorisType-Transport", "1");
    res.end(JSON.stringify(liveTransport(identity)));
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
  assert.deepEqual(paths, [transportPath + "/status", transportPath + "/status"]);
});

test("default Kestrel never falls back to SOAP on denial, an unavailable node or an unrelated HTTP handler", async (t) => {
  let status = 0;
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.writeHead(status).end("unavailable");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const c = new WshcmClient({
    host: "127.0.0.1",
    port: server.address().port,
    overHttps: false,
    username: "fixture",
    password: "test",
  });
  for (status of [401, 403, 410, 503, 200]) {
    await assert.rejects(
      new WshcmApi(c.createEvaluator()).execute({ code: "return 1;" }),
      (e) => e.details.executionStatus === "not_started",
    );
  }
  assert.deepEqual(paths, Array(5).fill(transportPath + "/status"));
});

test("status probes never install and do not accept a different generation", async (t) => {
  const expected = await getBundledKestrelIdentity();
  let calls = 0;
  const client = await fixture(
    t,
    (req, res) => {
      calls++;
      assert.equal(req.url, "/api/boristype/builds/" + expected.transportId + "/status");
      assert.equal(req.headers.accept, "application/vnd.boristype.status+json");
      res.setHeader("x-boristype-transport", "1");
      if (calls === 1) return res.writeHead(404).end();
      return res.end(JSON.stringify(liveTransport({ ...expected, transportId: "a".repeat(64) })));
    },
    "kestrel",
  );
  await assert.rejects(client.initialize(), /Unexpected Kestrel status/);
  await assert.rejects(client.initialize(), /loader status/);
  assert.equal(calls, 2);
});

test("a newer loader can extend diagnostics while the current generation keeps serving", async (t) => {
  const identity = await getBundledKestrelIdentity();
  const expected = liveTransport(identity);
  expected.runtime.installed.push("v11", "a".repeat(64));
  expected.runtime.loader.installed = 5;
  expected.runtime.restart = "required";
  const client = await fixture(
    t,
    (req, res) => {
      assert.equal(req.url, transportPath + "/status");
      res.setHeader("x-boristype-transport", "1");
      res.end(
        JSON.stringify({
          ...expected,
          runtime: { ...expected.runtime, newDiagnostic: true, loader: { ...expected.runtime.loader, revisionInfo: "new" } },
        }),
      );
    },
    "kestrel",
  );
  assert.deepEqual(await client.getTransportStatus(), expected);
  await client.initialize();
});

test("Kestrel confirms its exact generation before a write, even after a lost installation reply", async (t) => {
  const identity = await getBundledKestrelIdentity();
  for (const state of ["active", "lost", "conflict", "restart_required", "wrong_receipt", "unconfirmed"]) {
    await t.test(state, async (t) => {
      let stages = 0,
        writes = 0;
      const client = await fixture(
        t,
        (req, res) => {
          if (req.url === "/spxml_web/main.htm") return res.end();
          if (req.url === transportPath + "/objects/apply") {
            writes++;
            res.setHeader("x-boristype-objects", "1");
            return res.end("saved");
          }
          if (!stages || state === "unconfirmed") return res.writeHead(404).end();
          res.setHeader("x-boristype-transport", "1");
          res.end(
            JSON.stringify(
              liveTransport({ ...identity, ...(state === "conflict" ? { buildId: "11111111-1111-1111-1111-111111111111" } : {}) }, true),
            ),
          );
        },
        "kestrel",
      );
      const { soap, files } = installerFixture(({ transportId, buildId }) => {
        stages++;
        if (state === "lost") throw new WshcmRequestError("network", "lost installer reply");
        return {
          status: state === "restart_required" ? state : "active",
          installedTransportId: state === "wrong_receipt" ? "a".repeat(64) : transportId,
          installedBuildId: buildId,
          changed: true,
        };
      });
      t.mock.method(InstallerSoap.prototype, "callMethod", soap.callMethod);
      const save = client.applyProjectObject("test", "1", Buffer.from("<test/>"), false);
      const ready = state === "active" || state === "lost";
      if (ready) assert.equal(await save, "saved");
      else
        await assert.rejects(
          save,
          (err) => err.dispatched === false && /restart_required|Conflicting|did not confirm|not confirmed/.test(err.message),
        );
      assert.equal(stages, 1);
      assert.equal(files.size, 0);
      assert.equal(writes, ready ? 1 : 0);
    });
  }
});

test("a failed BS warmup is reported before dispatch and never triggers installation or replay", async (t) => {
  const paths = [];
  let ready = false;
  const identity = await getBundledKestrelIdentity();
  const client = await fixture(
    t,
    (req, res) => {
      paths.push(req.url);
      const marker = req.url.endsWith("/status") ? "x-boristype-transport" : "x-boristype-platform";
      res.setHeader(marker, "1");
      if (ready && req.url.endsWith("/status")) return res.end(JSON.stringify(liveTransport(identity)));
      res.writeHead(503, { "x-boristype-warmup": "xquery.bs", "x-boristype-dispatch": "not-attempted" }).end("private details");
    },
    "kestrel",
  );
  const execute = () => client.createEvaluator().eval("return 1;");
  const notStarted = (error) => {
    assert.equal(error.details.executionStatus, "not_started");
    assert.equal(error.cause.dispatched, false);
    assert.match(error.message, /warmup.*xquery\.bs/i);
    assert.doesNotMatch(error.message, /private details/);
    return true;
  };
  await assert.rejects(execute, notStarted);
  ready = true;
  await assert.rejects(execute, notStarted);
  assert.deepEqual(paths, [transportPath + "/status", transportPath + "/status", transportPath + "/execute"]);
});

test("incompatible transports stop before execution, including after a loader change", async (t) => {
  const paths = [];
  const live = liveTransport(await getBundledKestrelIdentity());
  const client = await fixture(
    t,
    (req, res) => {
      paths.push(req.url);
      if (paths.length === 2) {
        res.setHeader("x-boristype-transport", "1");
        return res.end(JSON.stringify(live));
      }
      res.writeHead(409, { "x-boristype-error": "incompatible-transport", "x-boristype-dispatch": "not-attempted" }).end();
    },
    "kestrel",
  );
  await assert.rejects(client.getTransportStatus(), { statusCode: 409, message: /incompatible-transport.*update/i });
  const execute = () => client.createEvaluator().eval("return 1;");
  for (let i = 0; i < 2; i++)
    await assert.rejects(execute, (e) => e.details.executionStatus === "not_started" && /incompatible-transport/.test(e.message));
  assert.deepEqual(
    paths,
    ["/status", "/status", "/execute", "/status"].map((route) => transportPath + route),
  );
});

test("control routes check identity, preview by default and never call the installer", async (t) => {
  const expected = await getBundledKestrelIdentity();
  const calls = [];
  let mismatch = false;
  const client = await fixture(
    t,
    (req, res) => {
      calls.push(req.url);
      if (req.url.endsWith("/diagnostics")) return res.writeHead(404).end();
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const { action, generation, apply, buildId } = JSON.parse(body);
        assert.equal(buildId, expected.buildId);
        res.writeHead(200, { "x-boristype-transport": "1" }).end(
          JSON.stringify({
            ...expected,
            result: {
              action,
              generation: mismatch ? "v2" : generation,
              applied: apply,
              changed: true,
              restartRequired: true,
              error: null,
            },
          }),
        );
      });
    },
    "kestrel",
  );
  await assert.rejects(client.getTransportDiagnostics(), { statusCode: 404 });
  await assert.rejects(client.manageTransportGeneration("disable", "abc"));
  assert.equal((await client.manageTransportGeneration("disable", "v1")).applied, false);
  mismatch = true;
  await assert.rejects(client.manageTransportGeneration("enable", "v1", true), /receipt/);
  assert.deepEqual(
    calls,
    ["/diagnostics", "/generations", "/generations"].map((p) => transportPath + p),
  );
});

test("verified queue refusals report no dispatch without replaying a file write", async (t) => {
  const live = liveTransport(await getBundledKestrelIdentity());
  let attempts = 0;
  let reason = "queue-timeout";
  const client = await fixture(
    t,
    (req, res) => {
      if (req.url.endsWith("/status")) return res.writeHead(200, { "x-boristype-transport": "1" }).end(JSON.stringify(live));
      attempts++;
      res.writeHead(429, { "x-boristype-error": reason, "x-boristype-dispatch": "not-attempted" }).end("private");
    },
    "kestrel",
  );
  const write = () => client.createEvaluator().directFileCall("DeleteJson", "x-local://test", {});
  for (reason of ["queue-timeout", "queue-full", "request-limit"])
    await assert.rejects(write(), (e) => e.dispatched === false && e.cause.statusCode === 429 && e.message.includes(reason));
  reason = "other";
  await assert.rejects(write(), { statusCode: 429 });
  assert.equal(attempts, 4);
});
