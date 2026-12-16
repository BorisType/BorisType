// Opt-in against a disposable HCM node with the component already installed.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { getBundledKestrelIdentity, WshcmApi, WshcmClient, WshcmSoapFault } from "../../../../ws-client/build/index.js";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD");
const port = process.env.WSHCM_PORT || 80;
const https = process.env.WSHCM_HTTPS === "true";
const base = { host, port, username, password, overHttps: https };
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const local = await mkdtemp(join(tmpdir(), "btc-http-test-"));
const root = "x-local://data_local/btc-" + randomUUID();
const fixture = (name) => fileURLToPath(new URL("./test-scripts/" + name + ".bs", import.meta.url));
const authorCode = await readFile(fixture("author"), "utf8");
const direct = join(local, "direct");
const noProxy = [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1"].filter(Boolean).join(",");
const directEnv = { ...process.env, NO_PROXY: noProxy, no_proxy: noProxy };
const runDirect = (...args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: direct, env: directEnv, timeout: 90000 });
// Only exec and module activation use the authenticated Kestrel RPC adapter.
let requests = 0;
const unexpectedPaths = [];
const proxy = createServer((req, res) => {
  const allowed =
    req.method === "GET"
      ? [transportPath + "/status", transportPath + "/system/info"].includes(req.url)
      : req.method === "POST" &&
        (req.url === transportPath + "/files" ||
          req.url === transportPath + "/objects/read" ||
          req.url === transportPath + "/objects/mutate" ||
          req.url === transportPath + "/objects/apply" ||
          (req.url === "/api/spxml/CallMethod" && req.headers["content-type"] === "application/vnd.boristype.call.v1+json"));
  if (!allowed) {
    unexpectedPaths.push(req.url);
    res.writeHead(404).end();
    return;
  }
  requests++;
  const upstream = (https ? httpsRequest : httpRequest)(
    {
      hostname: host,
      port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `${host}:${port}` },
    },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});
async function verifyDispatchRights() {
  const control = new WshcmClient(base);
  await control.initialize();
  const missingMethod = "bt_missing_" + randomUUID().replaceAll("-", "");
  for (const client of [control, new WshcmClient({ ...base, transport: "kestrel" })]) {
    await assert.rejects(client.callMethod("tools", missingMethod), (error) => {
      assert.ok(error instanceof WshcmSoapFault);
      assert.equal(error.message, "ERR: (Server) Internal Server Error");
      return true;
    });
  }
  const ev = control.createEvaluator();
  const tag = "btc" + randomUUID().replaceAll("-", "");
  const module = "x-local://data_local/" + tag + ".bs";
  const marker = "x-local://data_local/" + tag + ".txt";
  const account = { username: tag, password: randomBytes(20).toString("hex") };
  let accountId, actorEvaluator;
  try {
    await control.callMethod("tools", "put_url_text_server", [
      module,
      [
        '"META:ALLOW-CALL-FROM-CLIENT:1"',
        "function visible() { return 47; }",
        "function internal_only() { return 53; }",
        '"META:ALLOW-CALL-FROM-CLIENT:1"',
        `function mark(value) { PutUrlText("${marker}", value); return true; }`,
      ].join("\n"),
    ]);
    accountId = await ev.eval(`var d=OpenNewDoc("x-local://wtv/wtv_collaborator.xmd");d.BindToDb(DefaultDb);
      d.TopElem.code="${tag}";d.TopElem.login="${tag}";d.TopElem.password="${account.password}";
      d.TopElem.lastname="CLI acceptance";d.TopElem.access.is_arm_admin=false;d.Save();return StrInt(d.DocID);`);
    assert.match(accountId, /^[0-9]+$/);
    async function status(client, method) {
      try {
        return (await client.callMethod(module, method)) === 47n ? "allowed" : "unexpected";
      } catch (error) {
        return error.statusCode ?? error.name;
      }
    }
    const results = [];
    for (const transport of ["soap", "kestrel"]) {
      const client = new WshcmClient({ ...base, transport });
      assert.equal(await status(client, "visible"), "allowed");
      const privateCall = await status(client, "internal_only");
      const restricted = await status(new WshcmClient({ ...base, ...account, transport }), "visible");
      const invalid = await status(new WshcmClient({ ...base, password: randomUUID(), transport }), "visible");
      assert.ok([401, 403, 500, "WshcmSoapFault"].includes(privateCall));
      assert.ok([401, 403, 500, "WshcmSoapFault"].includes(restricted));
      assert.ok([401, 403].includes(invalid));
      results.push([privateCall, restricted, invalid]);
    }
    assert.deepEqual(results[0], results[1]);
    console.log("Stock and Kestrel POST denial status (non-exported method / restricted user / bad password):", results[1].join("/"));
    const kestrel = new WshcmClient({ ...base, ...account, transport: "kestrel" });
    actorEvaluator = kestrel.createEvaluator();
    const directApi = new WshcmApi(actorEvaluator);
    const files = directApi.files;
    const scriptDenied = (e) => e.details?.executionStatus === "not_started" && e.cause?.statusCode === 403;
    const transfer = kestrel.createEvaluator().directFileCall;
    const otherAdmin = new WshcmClient({ ...base, transport: "kestrel" }).createEvaluator().directFileCall;
    const stock = new WshcmClient({ ...base, ...account });
    const denied = (expected) => (err) => err.statusCode === expected;
    async function setAccess(arm, content, role) {
      await ev.eval(`var d=OpenDoc(UrlFromDocID(Int("${accountId}")));
        d.TopElem.access.is_arm_admin=${arm};d.TopElem.access.is_content_admin=${content};
        d.TopElem.access.access_role="${role}";d.Save();return true;`);
    }
    await assert.rejects(stock.initialize(), denied(401));
    await assert.rejects(kestrel.initialize(), denied(401));
    await assert.rejects(files.info({ path: marker }), denied(401));
    await assert.rejects(directApi.systemInfo(), denied(401));
    await assert.rejects(directApi.objects.listTypes({ kind: "object", limit: 1 }), denied(401));
    await setAccess(true, false, "read_only");
    await stock.initialize();
    const fresh = new WshcmClient({ ...base, ...account, transport: "kestrel" });
    await assert.rejects(fresh.callMethod(module, "visible"), denied(403));
    await assert.rejects(kestrel.initialize(), denied(403));
    await assert.rejects(directApi.systemInfo({ includeReport: true }), denied(403));
    await assert.rejects(directApi.objects.listDataTypes({ limit: 1 }), denied(403));
    await assert.rejects(files.write({ path: marker, content: "denied" }), denied(403));
    const invoke = kestrel.createEvaluator().directPlatformCall;
    for (const route of ["objects/mutate", "custom-fields", "packages", "agents/run", "xquery"]) {
      await assert.rejects(invoke(route, {}), (error) => error.dispatched === false && /HTTP 403/.test(error.message));
    }

    await setAccess(true, false, "admin");
    await kestrel.initialize();
    assert.equal(await kestrel.callMethod(module, "mark", ["before revocation"]), true);
    assert.deepEqual(await directApi.execute({ code: authorCode }), { ok: true, value: { login: tag, number: -7n } });
    await verifyObjectCommands(account, accountId, ev);
    const snapshot = await files.read({ path: marker });
    const { id } = await transfer("UploadBegin", marker, { kind: "file", name: "notes", files: [{ relative: "notes", size: 1 }] });
    await assert.rejects(otherAdmin("UploadCancel", marker, { id }), denied(404));
    await assert.rejects(transfer("UploadFinish", marker, { id }), denied(409));
    await assert.rejects(transfer("UploadChunk", marker, { id, offset: 1, data: "QQ==" }), denied(409));
    await setAccess(true, false, "read_only");
    await assert.rejects(kestrel.callMethod(module, "mark", ["after revocation"]), denied(403));
    await assert.rejects(directApi.execute({ code: authorCode }), scriptDenied);
    await assert.rejects(
      files.edit({ path: marker, readToken: snapshot.readToken, edits: [{ oldText: "before", newText: "after" }] }),
      denied(403),
    );
    await assert.rejects(transfer("UploadChunk", marker, { id, offset: 0, data: "QQ==" }), denied(403));
    assert.equal(await ev.eval(`return LoadUrlText("${marker}");`), "before revocation");

    await setAccess(false, true, "admin");
    await stock.initialize();
    await assert.rejects(kestrel.initialize(), denied(403));
    await assert.rejects(kestrel.callMethod(module, "visible"), denied(403));
    await setAccess(true, false, "admin");
    assert.equal(await transfer("UploadCancel", marker, { id }), true);
    await assert.rejects(transfer("UploadCancel", marker, { id }), denied(404));
    await assert.rejects(files.move({ source: marker, destination: "x-local://trash/boristype_packages/test.txt" }), denied(403));
    console.log("Superuser admitted; read_only and content-only admin refused on GET and POST; revocation prevented the next write: OK");
  } finally {
    try {
      if (actorEvaluator) await actorEvaluator.close();
      if (accountId) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${accountId}")));return true;`);
      await ev.eval(`if (FilePathExists(UrlToFilePath("${marker}"))) DeleteFile("${marker}");DeleteFile("${module}");return true;`);
    } finally {
      await ev.close();
    }
  }
}

// Exercise both initial and incremental publishes through the actual watcher.
async function verifyDev(api, localRoot) {
  const project = join(localRoot, "watch");
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(join(project, "btconfig.properties"), await readFile(join(direct, "btconfig.properties")), { mode: 0o600 });
  const remote = root.slice("x-local://".length) + "/watch";
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "watch-fixture", version: "1.0.0", "ws:package": "standalone", "ws:name": "watch-fixture", "ws:root": remote }),
  );
  await writeFile(
    join(project, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { rootDir: "src", outDir: "build", target: "ES2022", skipLibCheck: true }, include: ["src/**/*"] }),
  );
  const input = join(project, "src", "sample.ts");
  await writeFile(input, 'var testReceipt = "first";');
  const watcher = spawn(process.execPath, [cli, "dev"], { cwd: project, env: directEnv, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [watcher.stdout, watcher.stderr])
    stream.on("data", (chunk) => {
      output = (output + chunk).slice(-8000);
    });
  const exited = once(watcher, "exit");
  async function waitPush(count) {
    const until = Date.now() + 30000;
    while ((output.match(/Auto-push completed successfully/g) ?? []).length < count) {
      if (watcher.exitCode !== null || Date.now() > until || output.includes("Auto-push failed")) throw new Error("Dev watcher: " + output);
      await delay(100);
    }
  }
  try {
    await waitPush(1);
    const files = await api.files.list({ path: "x-local://" + remote });
    const name = files.entries.find((entry) => entry.name.startsWith("sample."))?.name;
    assert.ok(name, "compiled sample missing");
    const path = "x-local://" + remote + "/" + name;
    assert.match((await api.files.read({ path })).content, /first/);
    await writeFile(input, 'var testReceipt = "second";');
    await waitPush(2);
    assert.match((await api.files.read({ path })).content, /second/);
    for (const entry of files.entries) if (!entry.isDirectory) await api.files.delete({ path: "x-local://" + remote + "/" + entry.name });
    console.log("CLI dev: initial push and watched TypeScript update read back through direct API: OK");
  } finally {
    watcher.kill("SIGINT");
    const terminate = setTimeout(() => watcher.kill("SIGKILL"), 2000);
    try {
      await exited;
    } finally {
      clearTimeout(terminate);
    }
  }
}

async function verifyObjectCommands(editor, editorId, control) {
  const cwd = join(local, "rpc");
  await mkdir(cwd);
  await writeFile(
    join(cwd, "btconfig.properties"),
    [`host=${host}`, `port=${port}`, `https=${https}`, `username=${username}`, `password=${password}`, "transport=kestrel"].join("\n"),
    { mode: 0o600 },
  );
  const run = async (...args) =>
    JSON.parse((await promisify(execFile)(process.execPath, [cli, "objects", ...args, "--json"], { cwd, env: directEnv })).stdout);
  const directCommand = async (command, invoke) => {
    const before = requests;
    try {
      return JSON.parse((await invoke()).stdout);
    } finally {
      if (["create", "patch", "replace", "trash"].includes(command))
        assert.equal(requests - before, 2, "Expected one status check and one object mutation for " + command);
    }
  };
  const directObjects = (...args) => directCommand(args[0], () => runDirect("objects", ...args, "--json"));
  const editorDir = join(local, "editor");
  await mkdir(editorDir);
  await writeFile(
    join(editorDir, "btconfig.properties"),
    [
      "host=127.0.0.1",
      `port=${proxy.address().port}`,
      "https=false",
      `username=${editor.username}`,
      `password=${editor.password}`,
      "transport=kestrel",
    ].join("\n"),
    { mode: 0o600 },
  );
  const asEditor = (...args) =>
    directCommand(args[0], () =>
      promisify(execFile)(process.execPath, [cli, "objects", ...args, "--json"], { cwd: editorDir, env: directEnv }),
    );
  const audit = async (id) =>
    JSON.parse(
      await control.eval(`var d=OpenDoc(UrlFromDocID(Int("${id}"))).TopElem.doc_info;
    return EncodeJson([StrInt(d.creation.user_id.Value), String(d.creation.user_login.Value),
      StrInt(d.modification.user_id.Value), String(d.modification.user_login.Value)]);`),
    );
  const creatorId = await control.eval("return StrInt(CurRequest.AuthUserID);");
  const form = "x-local://wtv/wtv_cost_center.xmd";
  const types = await directObjects("types", "--object-type", "cost_center", "--kind", "object");
  assert.equal(types.items[0].formUrl, form);
  assert.deepEqual(types, await run("types", "--object-type", "cost_center", "--kind", "object", "--transport", "soap"));
  assert.deepEqual(await directObjects("types", "--limit", "3"), await run("types", "--limit", "3", "--transport", "soap"));
  const shape = await directObjects("form", form);
  assert.deepEqual(shape, await run("form", form, "--transport", "soap"));
  const customForm = "x-local://custom/btc-" + randomUUID() + ".xmd";
  await control.eval(
    `PutUrlText(${JSON.stringify(customForm)}, '<SPXML-FORM><cli_sample><name TYPE="string"/></cli_sample></SPXML-FORM>'); return true;`,
  );
  try {
    const custom = await directObjects("form", customForm);
    assert.equal(custom.root, "cli_sample");
    assert.deepEqual(custom, await run("form", customForm, "--transport", "soap"));
  } finally {
    await control.eval(`DeleteFile(${JSON.stringify(customForm)});return true;`);
  }
  await assert.rejects(
    directObjects("form", "x-local://data_local/unregistered.xmd"),
    (e) => e.code === 1 && /FormUnavailable/.test(e.stderr),
  );
  await assert.rejects(
    directObjects("form", "x-local://wtv/unregistered_fixture.xmd"),
    (e) => e.code === 1 && /FormUnavailable/.test(e.stderr),
  );
  assert.deepEqual(await directObjects("data-types", "--limit", "1"), await run("data-types", "--limit", "1", "--transport", "soap"));
  const marker = "btc-commands-" + randomUUID();
  const source = join(cwd, "source.xml");
  await writeFile(source, `<cost_center><name>before</name><code>${marker}</code></cost_center>`);
  await assert.rejects(
    directObjects("create", "--form", "x-local://wtv/unregistered_fixture.xmd", "--from", source),
    (e) => e.code === 1 && /FormUnavailable/.test(e.stderr),
  );
  const secondSource = join(cwd, "other-type.xml");
  await writeFile(secondSource, `<subdivision><code>${marker}</code><name>another registered type</name></subdivision>`);
  const otherType = await directObjects("create", "--form", "x-local://wtv/wtv_subdivision.xmd", "--from", secondSource);
  try {
    assert.equal((await directObjects("get", otherType.id)).root, "subdivision");
  } finally {
    await directObjects("trash", otherType.id);
  }
  const { id } = await directObjects("create", "--form", form, "--from", source);
  try {
    const initial = await directObjects("get", id);
    assert.ok(initial.xml.includes(marker));
    assert.deepEqual((await audit(id)).slice(0, 2), [creatorId, username]);
    assert.match(initial.revision, /^[a-f0-9]{64}$/);
    assert.deepEqual(initial, await run("get", id, "--transport", "soap"));
    await writeFile(source, "<cost_center><name>patched</name></cost_center>");
    const http = new WshcmClient({ ...base, host: "127.0.0.1", port: proxy.address().port, overHttps: false, transport: "kestrel" });
    const mutate = http.createEvaluator().directPlatformCall;
    const wire = {
      mode: "patch",
      id,
      formUrl: form,
      xml: "<cost_center><name>preview</name></cost_center>",
      expected: { formUrl: form, xml: initial.xml, schemaXml: shape.xml },
      dryRun: true,
    };
    await assert.rejects(mutate("objects/mutate", { ...wire, nodes: [] }), (e) => e.statusCode === 400);
    const invalid = JSON.parse(await mutate("objects/mutate", { ...wire, xml: "<cost_center><doc_info/></cost_center>" }));
    assert.equal(invalid.writeStatus, "not_attempted");
    assert.match(invalid.error.message, /doc_info/);
    const byId = { mode: "patch", byId: true, id, xml: wire.xml, dryRun: true, ifMatch: initial.revision };
    const preview = JSON.parse(await mutate("objects/mutate", byId));
    assert.deepEqual(
      [preview.ok, preview.formUrl, preview.root, preview.changed, preview.writeStatus],
      [true, form, "cost_center", true, "not_attempted"],
    );
    const args = ["patch", id, "--from", source, "--if-match", initial.revision];
    assert.equal((await asEditor(...args, "--dry-run")).writeStatus, "not_attempted");
    assert.equal((await directObjects("get", id)).revision, initial.revision);
    assert.equal((await asEditor(...args)).writeStatus, "saved");
    assert.deepEqual(await audit(id), [creatorId, username, editorId, editor.username]);
    const stale = JSON.parse(await mutate("objects/mutate", wire));
    assert.deepEqual([stale.error.code, stale.writeStatus], ["Conflict", "not_attempted"]);
    const staleTrash = JSON.parse(await mutate("objects/mutate", { mode: "trash", byId: true, id, ifMatch: initial.revision }));
    assert.deepEqual([staleTrash.id, staleTrash.error.code, staleTrash.deleteStatus], [id, "Conflict", "not_attempted"]);
    const patched = await directObjects("get", id, "--out", "snapshot.xml");
    const fullXml = await readFile(patched.path, "utf8");
    assert.ok(fullXml.includes(marker));
    assert.equal(fullXml, (await run("get", id, "--transport", "soap")).xml);
    await assert.rejects(asEditor(...args), (error) => error.code === 1 && /revision/i.test(error.stderr));
    await writeFile(source, fullXml.replace("<name>patched</name>", "<name>full-copy</name>"));
    assert.equal((await asEditor("replace", id, "--from", source, "--if-match", patched.revision)).id, id);
    assert.deepEqual(await audit(id), [creatorId, username, editorId, editor.username]);
    const afterCopy = await directObjects("get", id);
    assert.ok(afterCopy.xml.includes("<name>full-copy</name>"));
    await writeFile(source, `<cost_center><name>replaced</name><code>${marker}</code></cost_center>`);
    assert.equal((await asEditor("replace", id, "--from", source, "--if-match", afterCopy.revision)).id, id);
    assert.ok((await directObjects("get", id)).xml.includes("<name>replaced</name>"));
    assert.deepEqual(await audit(id), [creatorId, username, editorId, editor.username]);
  } finally {
    assert.equal((await directObjects("trash", id)).deleteStatus, "deleted");
  }
  console.log("Object CLI: registry, form and full snapshot match SOAP; preview, patch, revision guard, replace and trash: OK");
}

async function verifyFileCommands(transport, control) {
  const target = transport === "soap" ? ["--host", host, "--port", String(port), ...(https ? ["--https"] : [])] : [];
  const file = async (...args) => {
    const before = requests;
    try {
      return JSON.parse((await runDirect("files", ...args, "--json", "--transport", transport, ...target)).stdout);
    } finally {
      if (transport === "kestrel") assert.equal(requests - before, 2, "Expected one status check and one file operation for " + args[0]);
    }
  };
  const path = root + "/notes.txt";
  const moved = root + "/moved.txt";
  const localSource = join(local, "notes.txt");
  const contents = "первая\r\nвторая";
  const edited = "первая\r\nтретья";
  const edits = JSON.stringify([{ oldText: "вторая", newText: "третья" }]);
  const conflict = (error) => error.code === 1 && /Conflict/.test(error.stderr);
  const checkBytes = async (text, sha256) => {
    const encoded = await control.eval(`return Base64Encode(LoadFileData(UrlToFilePath(${JSON.stringify(path)})));`);
    const bytes = Buffer.from(encoded, "base64");
    assert.deepEqual(bytes, Buffer.from("\uFEFF" + text, "utf8"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256);
  };
  await file("mkdir", root);
  await writeFile(localSource, "исходный");
  const created = await file("write", path, "--from", localSource);
  await checkBytes("исходный", created.sha256);
  await writeFile(localSource, contents);
  const written = await file("write", path, "--from", localSource, "--overwrite");
  await checkBytes(contents, written.sha256);
  const read = await file("read", path);
  assert.equal(read.content, contents);
  assert.equal(read.sha256, written.sha256);
  assert.ok(!Object.hasOwn(read, "readToken"));

  const edit = (...flags) => file("edit", path, "--edits", edits, ...flags);
  const preview = await edit("--dry-run", "--if-match", written.sha256);
  assert.deepEqual([preview.status, preview.content, preview.previousSha256], ["dry_run", edited, written.sha256]);
  await checkBytes(contents, written.sha256);
  await assert.rejects(edit("--if-match", created.sha256), conflict);
  await checkBytes(contents, written.sha256);
  const applied = await edit("--if-match", written.sha256);
  assert.deepEqual([applied.status, applied.sha256], ["applied", preview.sha256]);
  await checkBytes(edited, applied.sha256);
  const overwrite = (hash) => file("write", path, "--from", localSource, "--overwrite", "--if-match", hash);
  await assert.rejects(overwrite(written.sha256), conflict);
  await checkBytes(edited, applied.sha256);
  const replaced = await overwrite(applied.sha256);
  await checkBytes(contents, replaced.sha256);
  const unconditional = await edit();
  await checkBytes(edited, unconditional.sha256);
  assert.equal((await file("search", root, "--query", "третья")).matches.length, 1);
  assert.equal((await file("move", path, moved)).moved, true);
  assert.equal((await file("info", moved)).isDirectory, false);
  assert.equal((await file("list", root)).entries[0].name, "moved.txt");
  assert.equal((await file("delete", moved)).deleted, true);
  console.log(
    `${transport} files: all nine subcommands, unconditional and conditional edits and overwrites, dry run and original bytes verified.`,
  );
}

let scriptEvaluator;
try {
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  await mkdir(direct);
  await writeFile(
    join(direct, "btconfig.properties"),
    [
      `username=${username}`,
      `password=${password}`,
      "host=127.0.0.1",
      `port=${proxy.address().port}`,
      "https=false",
      "transport=kestrel",
    ].join("\n"),
    { mode: 0o600 },
  );
  await verifyDispatchRights();
  const soapInfo = new WshcmClient(base);
  await soapInfo.initialize();
  const reference = soapInfo.createEvaluator();
  try {
    const expected = await new WshcmApi(reference).systemInfo({ includeReport: true });
    const before = requests;
    const actual = JSON.parse((await runDirect("system", "info", "--report", "--json")).stdout);
    assert.equal(requests - before, 2);
    assert.deepEqual(actual.summary, expected.summary);
    assert.ok(expected.report?.length && actual.report === expected.report, "Full reports must match including line endings");
    console.log("CLI system info: authenticated status and report; summary and native report match SOAP: OK");
  } finally {
    assert.ok(await reference.close(), "System info control evaluator cleanup failed");
  }
  const scriptResult = JSON.parse((await runDirect("exec", fixture("author"))).stdout);
  assert.deepEqual(scriptResult, { ok: true, value: { login: username, number: "-7" } });
  await assert.rejects(runDirect("exec", fixture("error")), (e) => {
    assert.equal(e.code, 1);
    const result = JSON.parse(e.stdout);
    assert.match(result.error.message, /expected test error/);
    assert.deepEqual(result, { ok: false, error: { phase: "execution", message: result.error.message } });
    return true;
  });
  scriptEvaluator = new WshcmClient({
    ...base,
    transport: "kestrel",
    host: "127.0.0.1",
    overHttps: false,
    port: proxy.address().port,
  }).createEvaluator();
  const api = new WshcmApi(scriptEvaluator);
  const pair = await api.execute({ code: await readFile(fixture("two-documents"), "utf8") });
  assert.equal(pair.ok, true);
  assert.equal(pair.value.length, 2);
  assert.notEqual(pair.value[0].id, pair.value[1].id);
  for (const saved of pair.value) {
    assert.equal(typeof saved.id, "bigint");
    assert.deepEqual([saved.createdBy, saved.editedBy], [username, username]);
  }
  console.log("One local script saved and reopened two documents under the authenticated author: OK");
  const values = await api.execute({ code: await readFile(fixture("values"), "utf8") });
  assert.deepEqual(values, {
    ok: true,
    value: {
      limits: [-(1n << 63n), (1n << 63n) - 1n],
      missing: undefined,
      real: 1.25,
      special: [NaN, Infinity, -Infinity, -0],
      text: "line1\r\nline2",
      xml: { name: "hello" },
    },
  });
  assert.deepEqual(await api.execute({ code: authorCode + "// " + randomUUID() }), { ok: true, value: { login: username, number: -7n } });
  for (const transport of ["soap", "kestrel"]) {
    const client = new WshcmClient({ ...base, password: randomUUID(), transport });
    await assert.rejects(client.initialize(), (e) => e.statusCode === 401);
  }
  console.log("Basic identity, script return, script error, invalid Basic: OK");

  const fileControl = new WshcmClient(base).createEvaluator();
  try {
    for (const transport of ["soap", "kestrel"]) await verifyFileCommands(transport, fileControl);
  } finally {
    await fileControl.close();
  }
  const file = async (...args) => JSON.parse((await runDirect("files", ...args, "--json")).stdout);

  const tree = join(local, "tree");
  await mkdir(join(tree, "nested"), { recursive: true });
  const binary = randomBytes(4 * 1024 * 1024 + 257);
  await writeFile(join(tree, "nested", "binary.dat"), binary);
  await writeFile(join(tree, "it's.txt"), "Привет!");
  await writeFile(join(tree, "empty.bin"), "");
  const uploaded = JSON.parse((await runDirect("upload", tree, root)).stdout);
  assert.equal(uploaded.length, 1);
  const copy = join(local, "copy");
  await runDirect("download", uploaded[0], copy, "--chunk-size", "524288");
  assert.deepEqual(await readFile(join(copy, "nested", "binary.dat")), binary);
  assert.equal(await readFile(join(copy, "it's.txt"), "utf8"), "Привет!");
  assert.equal((await readFile(join(copy, "empty.bin"))).length, 0);
  const renamed = root + "/renamed.txt";
  const [renamedUrl] = JSON.parse((await runDirect("upload", join(tree, "it's.txt"), renamed)).stdout);
  await runDirect("upload", join(tree, "empty.bin"), renamed);
  await runDirect("download", renamedUrl, join(local, "replaced"));
  assert.equal((await readFile(join(local, "replaced"))).length, 0);
  await file("delete", renamed);
  const glob = join(local, "glob");
  await mkdir(glob);
  await writeFile(join(glob, "first"), "1");
  await writeFile(join(glob, "second"), "2");
  assert.equal(JSON.parse((await runDirect("upload", glob + "/*", root)).stdout).length, 2);
  for (const [name, value] of [
    ["first", "1"],
    ["second", "2"],
  ]) {
    assert.equal((await file("read", root + "/" + name)).content, value);
    await file("delete", root + "/" + name);
  }
  console.log("CLI directory upload and download: multiple chunks, 4 MiB chunk, text and binary byte for byte: OK");
  for (const name of ["tree/nested/binary.dat", "tree/it's.txt", "tree/empty.bin"]) {
    await file("delete", root + "/" + name);
  }
  const artifact = "btc-" + randomUUID() + ".txt";
  await mkdir(join(direct, "dist", "data_local"), { recursive: true });
  await writeFile(join(direct, "dist", "data_local", artifact), "push receipt");
  await mkdir(join(direct, "dist", "wt"));
  await writeFile(join(direct, "dist", "wt", artifact), "second directory");
  // This fixture needs a clean installation. Preserve an existing project's startup registration.
  const activationControl = new WshcmClient(base).createEvaluator();
  const registry = "x-local://source/api_ext.xml";
  const initUrl = "x-local://wt/bt-startup-objects/init.xml";
  const activationFile = root + "/activated.txt";
  try {
    for (const url of [registry, initUrl]) {
      assert.equal(
        await activationControl.eval(`return FilePathExists(UrlToFilePath(${JSON.stringify(url)}));`),
        false,
        "Use a disposable node without an existing startup registration",
      );
    }
    await mkdir(join(direct, "dist", "source"));
    await mkdir(join(direct, "dist", "components"));
    await mkdir(join(direct, "dist", "wt", "bt-startup-objects"));
    await writeFile(join(direct, "dist", "components", artifact), "component directory");
    await writeFile(
      join(direct, "dist", "source", "api_ext.xml"),
      `<api_ext><apis><api><name>module:bt-startup-objects</name><libs><lib><path>${initUrl}</path></lib></libs></api></apis></api_ext>`,
    );
    const init = join(direct, "dist", "wt", "bt-startup-objects", "init.xml");
    await writeFile(
      init,
      `<SPXML-INLINE-FORM><OnInit PROPERTY="1" EXPR="PutUrlText('${activationFile}', 'init ran')"/></SPXML-INLINE-FORM>`,
    );
    await runDirect("push");
    assert.equal((await file("read", activationFile)).content, "init ran");
    await writeFile(init, `<SPXML-INLINE-FORM><OnInit PROPERTY="1" EXPR="throw 'expected activation failure'"/></SPXML-INLINE-FORM>`);
    await assert.rejects(runDirect("push"), /expected activation failure/);
    for (const path of [activationFile, registry, initUrl, "x-local://components/" + artifact]) await file("delete", path);
  } finally {
    await activationControl.close();
  }
  assert.equal((await file("read", "x-local://data_local/" + artifact)).content, "push receipt");
  assert.equal((await file("read", "x-local://wt/" + artifact)).content, "second directory");
  await file("delete", "x-local://data_local/" + artifact);
  await file("delete", "x-local://wt/" + artifact);
  const candidate = (randomBytes(8).readBigUInt64BE() >> 1n).toString();
  await mkdir(join(local, "cost_center"));
  const definition = join(local, "cost_center", candidate + ".xml");
  await writeFile(definition, "<cost_center><name>CLI preview</name></cost_center>");
  assert.equal(JSON.parse((await runDirect("objects", "apply", definition, "--dry-run")).stdout).status, "would_create");
  console.log("CLI push and objects apply --dry-run: OK");
  await verifyDev(api, local);
  assert.deepEqual(unexpectedPaths, []);
  assert.ok(requests > 20);
  console.log(`${requests} requests through the selected Kestrel transport: OK`);
  // Managed delete is file-only. Remove this run's three empty directories.
  const cleanup = new WshcmClient(base).createEvaluator();
  try {
    await cleanup.eval(
      ["tree/nested", "tree", "watch", ""]
        .map((suffix) => "DeleteDirectory(UrlToFilePath(" + JSON.stringify(suffix ? root + "/" + suffix : root) + "));")
        .join("\n") + "\nreturn true;",
    );
  } finally {
    await cleanup.close();
  }
} finally {
  if (scriptEvaluator) await scriptEvaluator.close();
  proxy.closeAllConnections();
  if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
  await rm(local, { recursive: true, force: true });
}
