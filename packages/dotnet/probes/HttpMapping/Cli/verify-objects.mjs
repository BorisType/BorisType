// Run on a disposable HCM node. All project XML stays in the local temporary directory.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getBundledKestrelIdentity, WshcmApi, WshcmClient } from "../../../../ws-client/build/index.js";

const transportPath = "/api/boristype/builds/" + (await getBundledKestrelIdentity()).transportId;

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Provide the disposable node and its full administrator");
const port = Number(process.env.WSHCM_PORT || 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const base = { host, port, username, password, overHttps };
const control = new WshcmClient({ ...base, transport: "soap" });
const ev = control.createEvaluator();
const local = await mkdtemp(join(tmpdir(), "btc-objects-"));
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const exec = promisify(execFile);
const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: local, timeout: 30000 });
const tag = "btc" + randomUUID().replaceAll("-", "");
const other = { username: tag, password: randomBytes(22).toString("hex") };
const id = (randomBytes(8).readBigUInt64BE() >> 1n || 1n).toString();
const dir = join(local, "objects", "cost_center");
const file = join(dir, id + ".xml");
const nameXml = (name) => "<cost_center><name>" + name + "</name></cost_center>";
let accountId,
  created = false;
const paths = [];
const soapMethods = [];
let observeSoap = false;
const proxy = createServer((req, res) => {
  const status = req.method === "GET" && req.url === transportPath + "/status";
  const soap = observeSoap && req.method === "POST" && req.url === "/api/spxml/CallMethod";
  const soapLogin = observeSoap && req.method === "GET" && req.url === "/spxml_web/main.htm";
  if (soap) {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.once("end", () => soapMethods.push(/<MethodName>([^<]+)<\/MethodName>/.exec(Buffer.concat(chunks).toString())?.[1]));
  }
  if (!status && !soap && !soapLogin) paths.push([req.method, req.url]);
  if (
    !status &&
    !soap &&
    !soapLogin &&
    (req.method !== "POST" || !["apply", "mutate", "read"].some((op) => req.url === transportPath + "/objects/" + op))
  ) {
    res.writeHead(404).end();
    return;
  }
  const upstream = (overHttps ? httpsRequest : httpRequest)(
    { hostname: host, port, path: req.url, method: req.method, headers: { ...req.headers, host: host + ":" + port } },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("error", () => res.destroy());
  req.pipe(upstream);
});

async function config(account) {
  await writeFile(
    join(local, "btconfig.properties"),
    [
      "transport=kestrel",
      "host=127.0.0.1",
      "port=" + proxy.address().port,
      "username=" + account.username,
      "password=" + account.password,
    ].join("\n"),
    { mode: 0o600 },
  );
}
async function apply(...opts) {
  const { stdout } = await run("objects", "apply", file, ...opts);
  return JSON.parse(stdout).status;
}
async function postObject(operation, body) {
  return fetch("http://127.0.0.1:" + proxy.address().port + transportPath + "/objects/" + operation, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64") },
    body: JSON.stringify(body),
  });
}
async function audit(objectId = id) {
  return JSON.parse(
    await ev.eval(`var t=OpenDoc(UrlFromDocID(Int("${objectId}"))).TopElem;var c=t.doc_info.creation;var m=t.doc_info.modification;
    return EncodeJson({name:t.name.Value,code:String(t.code.Value),createdBy:StrInt(c.user_id.Value),createdLogin:c.user_login.Value,
      editedBy:StrInt(m.user_id.Value),editedLogin:m.user_login.Value,xml:t.doc_info.Xml});`),
  );
}
function editRole(role) {
  return ev.eval(`var d=OpenDoc(UrlFromDocID(Int("${accountId}")));d.TopElem.access.access_role="${role}";d.Save();return true;`);
}

async function cliObject(transport, verb, ...args) {
  const calls = paths.length;
  const methods = soapMethods.length;
  try {
    return JSON.parse((await run("objects", verb, ...args, "--transport", transport, "--json")).stdout);
  } finally {
    const expectedRoute = transportPath + "/objects/" + (verb === "get" ? "read" : "mutate");
    assert.deepEqual(paths.slice(calls), transport === "soap" ? [] : [["POST", expectedRoute]], transport + " " + verb);
    assert.deepEqual(
      soapMethods.slice(methods),
      transport === "soap" ? ["put_url_text_server", "execute", "drop_self"] : [],
      transport + " " + verb,
    );
  }
}

async function verifyReadGrant(transport, id) {
  const client = new WshcmClient({ ...base, transport });
  await client.initialize();
  const evaluator = client.createEvaluator();
  try {
    const objects = new WshcmApi(evaluator).objects;
    const snapshot = await objects.get({ id });
    assert.ok(snapshot.xml.includes("🧪"));
    assert.ok(snapshot.readToken);
    const patch = { id, readToken: snapshot.readToken, xml: nameXml("SDK preview 🧪"), dryRun: true };
    assert.equal((await objects.patch(patch)).writeStatus, "not_attempted");
    await assert.rejects(objects.patch(patch), /ReadRequired/);
  } finally {
    await evaluator.close();
  }
}

async function verifyMutations(transport) {
  const peer = transport === "soap" ? "kestrel" : "soap";
  const xml = join(local, transport + "-update.xml");
  const objectId = await ev.eval(`var d=OpenNewDoc("x-local://wtv/wtv_cost_center.xmd");d.BindToDb(DefaultDb);
    d.TopElem.name="before";d.TopElem.code="${tag}";d.Save();return StrInt(d.DocID);`);
  let deleted = false;
  try {
    const get = (via) => cliObject(via, "get", objectId);
    const mutate = (verb, ...flags) => cliObject(transport, verb, objectId, ...(verb === "trash" ? [] : ["--from", xml]), ...flags);
    const initial = await get(peer);
    assert.deepEqual(await get(transport), initial);
    assert.equal(Object.hasOwn(initial, "readToken"), false);
    assert.match(initial.revision, /^[0-9a-f]{64}$/);
    const raw = await (await postObject("read", { operation: "get_object", id: objectId })).json();
    assert.equal(
      initial.revision,
      createHash("sha256")
        .update(JSON.stringify([raw.formUrl, raw.schemaXml, raw.xml]))
        .digest("hex"),
    );
    const before = await audit(objectId);
    const copy = await cliObject(transport, "copy", objectId);
    assert.match(copy.id, /^[1-9][0-9]*$/);
    assert.notEqual(copy.id, objectId);
    try {
      assert.deepEqual(Object.keys(copy), ["id"]);
      const copied = await audit(copy.id);
      assert.notEqual(before.editedBy, accountId);
      assert.deepEqual(
        [copied.name, copied.code, copied.createdBy, copied.createdLogin, copied.editedBy, copied.editedLogin],
        [before.name, before.code, before.createdBy, before.createdLogin, accountId, other.username],
      );
      assert.deepEqual(await audit(objectId), before);
    } finally {
      await ev.eval(`DeleteDoc(UrlFromDocID(Int("${copy.id}")));return true;`);
    }
    const name = 'Ёж 🧪 / "Линия" \\ строка';
    await writeFile(xml, nameXml(name));
    const preview = await mutate("patch", "--dry-run", "--if-match", initial.revision);
    assert.deepEqual([preview.changed, preview.dryRun, preview.writeStatus], [true, true, "not_attempted"]);
    assert.deepEqual(await audit(objectId), before);
    const patched = await mutate("patch", "--if-match", initial.revision);
    assert.deepEqual([patched.changed, patched.dryRun, patched.writeStatus], [true, false, "saved"]);
    const saved = await audit(objectId);
    assert.deepEqual(
      [saved.name, saved.code, saved.createdBy, saved.createdLogin, saved.editedBy, saved.editedLogin],
      [name, tag, before.createdBy, before.createdLogin, accountId, other.username],
    );
    await verifyReadGrant(transport, objectId);
    if (transport === "kestrel") {
      for (const extra of [{ byId: true }, { dryRun: false }, { xml: null }, { formUrl: initial.formUrl }]) {
        assert.equal((await postObject("mutate", { mode: "copy", id: objectId, ...extra })).status, 400);
      }
      const pageCopy = { mode: "copy_page_type", id: objectId, code: tag };
      for (const fields of [
        { name: null },
        { name: "" },
        { code: "invalid code" },
        { code: false },
        { actorId: accountId },
        { xml: null },
      ]) {
        assert.equal((await postObject("mutate", { ...pageCopy, ...fields })).status, 400);
      }
      const nul = await postObject("mutate", { byId: true, mode: "patch", id: objectId, xml: nameXml("bad\0value") });
      assert.equal(nul.status, 400);
      assert.deepEqual(await audit(objectId), saved);
    }
    const unchanged = await mutate("patch");
    assert.deepEqual([unchanged.changed, unchanged.writeStatus], [false, "not_attempted"]);
    const fresh = await get(peer);
    assert.notEqual(fresh.revision, initial.revision);
    assert.equal((await get(transport)).revision, fresh.revision);
    const conflict = (e) => e.code === 1 && /Conflict/.test(e.stderr);
    for (const verb of ["patch", "replace", "trash"]) {
      await assert.rejects(mutate(verb, "--if-match", initial.revision), conflict);
      assert.deepEqual(await audit(objectId), saved);
    }
    await writeFile(xml, nameXml("replacement"));
    assert.equal((await mutate("replace", "--if-match", fresh.revision)).writeStatus, "saved");
    const replaced = await audit(objectId);
    assert.deepEqual(
      [replaced.name, replaced.code, replaced.createdBy, replaced.editedBy],
      ["replacement", "", before.createdBy, accountId],
    );
    const after = await get(peer);
    assert.equal((await mutate("trash", "--if-match", after.revision)).deleteStatus, "deleted");
    deleted = true;
    assert.equal(
      await ev.eval(`return ArrayCount(XQuery("for $c in cost_centers where $c/id = ${objectId} return $c/Fields('id')"));`),
      0n,
    );
    console.log(transport + " object commands verified. Every read and mutation reached HCM once, including conditional conflicts.");
  } finally {
    if (!deleted) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${objectId}")));return true;`);
  }
}

try {
  await control.initialize();
  await ev.initialize();
  const actor = await ev.eval("return StrInt(CurRequest.AuthUserID);");
  assert.equal(await ev.eval(`return ArrayCount(XQuery("for $c in cost_centers where $c/id = ${id} return $c/Fields('id')"));`), 0n);
  await mkdir(dir, { recursive: true });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  await config(base);
  await writeFile(file, nameXml("A"));
  assert.equal(await apply("--dry-run"), "would_create");
  await config({ username, password: randomUUID() });
  await assert.rejects(() => apply(), /401/);
  await config(base);
  const invalid = await postObject("apply", { objectType: "cost_center", id, dryRun: true, xml: nameXml("A"), actor });
  assert.equal(invalid.status, 400);
  assert.equal(await apply(), "created");
  created = true;
  const a = await audit();
  assert.deepEqual([a.name, a.createdBy, a.createdLogin, a.editedBy, a.editedLogin], ["A", actor, username, actor, username]);
  accountId = await ev.eval(`var d=OpenNewDoc('x-local://wtv/wtv_collaborator.xmd');d.BindToDb(DefaultDb);
    d.TopElem.code='${tag}';d.TopElem.login='${tag}';d.TopElem.password='${other.password}';d.TopElem.lastname='CLI author';
    d.TopElem.access.is_arm_admin=true;d.TopElem.access.access_role='read_only';d.Save();return StrInt(d.DocID);`);
  assert.match(accountId, /^[0-9]+$/);
  await config(other);
  const localName = "Локальная правка 🧪";
  await writeFile(file, nameXml(localName));
  await assert.rejects(() => apply(), /403/);
  assert.deepEqual(await audit(), a);
  await editRole("admin");
  assert.equal(await apply("--dry-run"), "would_update");
  assert.deepEqual(await audit(), a);
  assert.equal(await apply(), "updated");
  const b = await audit();
  assert.deepEqual(
    [b.name, b.createdBy, b.createdLogin, b.editedBy, b.editedLogin],
    [localName, actor, username, accountId, other.username],
  );
  for (const [xml, expected] of [
    ["<cost_center><doc_info><creation><user_login>invalid</user_login></creation></doc_info></cost_center>", "doc_info"],
    ["<cost_center><id>0</id></cost_center>", "id must match"],
    ["<collaborator/>", "root must match"],
    ['<cost_center SPXML-FORM="x-local://wtv/wtv_collaborator.xmd"/>', "SPXML-FORM"],
  ]) {
    await writeFile(file, xml);
    await assert.rejects(
      () => apply(),
      (e) => {
        const receipt = JSON.parse(e.stdout);
        return receipt.ok === false && receipt.error.includes(expected) && receipt.writeStatus === "not_attempted";
      },
    );
    assert.deepEqual(await audit(), b);
  }
  await editRole("read_only");
  await writeFile(file, nameXml("revoked"));
  await assert.rejects(() => apply(), /403/);
  assert.deepEqual(await audit(), b);
  await config(base);
  await writeFile(file, nameXml(localName));
  assert.equal(await apply(), "unchanged");
  assert.deepEqual(await audit(), b);
  assert.ok(paths.length > 8);
  assert.ok(paths.every(([method, url]) => method === "POST" && url === transportPath + "/objects/apply"));
  // A patch saved first must survive apply. A patch arriving second must report a stale snapshot.
  const snapshot = await (await postObject("read", { operation: "get_object", id })).json();
  assert.equal(snapshot.ok, true);
  const { formUrl, xml, schemaXml } = snapshot;
  const [patchResponse, applyResponse] = await Promise.all([
    postObject("mutate", {
      mode: "patch",
      id,
      formUrl,
      dryRun: false,
      xml: "<cost_center><code>" + tag + "</code></cost_center>",
      expected: { formUrl, xml, schemaXml },
    }),
    postObject("apply", { objectType: "cost_center", id, dryRun: false, xml: nameXml("Concurrent apply") }),
  ]);
  assert.equal((await applyResponse.json()).status, "updated");
  const patch = await patchResponse.json();
  if (patch.ok) assert.equal(patch.writeStatus, "saved");
  else assert.deepEqual([patch.error.code, patch.writeStatus], ["Conflict", "not_attempted"]);
  const concurrent = await audit();
  assert.deepEqual([concurrent.name, concurrent.code], ["Concurrent apply", patch.ok ? tag : b.code]);
  await writeFile(file, nameXml("SOAP control"));
  const controlApply = await run(
    "objects",
    "apply",
    file,
    "--transport",
    "soap",
    "--host",
    host,
    "--port",
    String(port),
    ...(overHttps ? ["--https"] : []),
  );
  assert.equal(JSON.parse(controlApply.stdout).status, "updated");
  const stock = await audit();
  assert.deepEqual([stock.name, stock.createdBy, stock.editedBy, stock.editedLogin], ["SOAP control", actor, actor, username]);
  await editRole("admin");
  await config(other);
  observeSoap = true;
  for (const transport of ["soap", "kestrel"]) await verifyMutations(transport);
  console.log(
    paths.length +
      " direct object requests. Local XML created and updated a document. SOAP verified creator and editor, preview, unchanged, validation failures, role revocation and concurrent patch/apply.",
  );
} finally {
  try {
    if (created) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${id}")));return true;`);
    if (accountId) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${accountId}")));return true;`);
  } finally {
    await ev.close();
    proxy.closeAllConnections();
    if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
    await rm(local, { recursive: true, force: true });
  }
}
