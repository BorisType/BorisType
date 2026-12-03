// Run on a disposable Docker HCM node. The fixed startup directory must be unused.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WshcmClient } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
const container = process.argv[2];
assert.ok(host && username && password && container, "Provide the disposable node and its full administrator");
const port = Number(process.env.WSHCM_PORT || 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const base = { host, port, username, password, overHttps };
const control = new WshcmClient(base);
const ev = control.createEvaluator();
const local = await mkdtemp(join(tmpdir(), "btc-objects-"));
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const exec = promisify(execFile);
const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: local, timeout: 30000 });
const remote = "/WebsoftServer/wt/bt-startup-objects";
const tag = "btc" + randomUUID().replaceAll("-", "");
const other = { username: tag, password: randomBytes(22).toString("hex") };
const id = (randomBytes(8).readBigUInt64BE() >> 1n || 1n).toString();
const dir = join(local, "objects", "cost_center");
const file = join(dir, id + ".xml");
const nameXml = (name) => "<cost_center><name>" + name + "</name></cost_center>";
let deployed = false,
  accountId,
  created = false;
const paths = [];
const proxy = createServer((req, res) => {
  paths.push([req.method, req.url]);
  if (req.method !== "POST" || req.url !== "/api/boristype/v1/objects/apply") {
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
async function deploy(xml) {
  await writeFile(file, xml);
  await run("link", "--external-runtime");
  await exec("docker", ["cp", join(local, "dist/wt/bt-startup-objects") + "/.", container + ":" + remote + "/"]);
}
async function audit() {
  return JSON.parse(
    await ev.eval(`var t=OpenDoc(UrlFromDocID(Int("${id}"))).TopElem;var c=t.doc_info.creation;var m=t.doc_info.modification;
    return EncodeJson({name:t.name.Value,createdBy:StrInt(c.user_id.Value),createdLogin:c.user_login.Value,
      editedBy:StrInt(m.user_id.Value),editedLogin:m.user_login.Value,xml:t.doc_info.Xml});`),
  );
}
function editRole(role) {
  return ev.eval(`var d=OpenDoc(UrlFromDocID(Int("${accountId}")));d.TopElem.access.access_role="${role}";d.Save();return true;`);
}

try {
  await control.initialize();
  await ev.initialize();
  const actor = await ev.eval("return StrInt(CurRequest.AuthUserID);");
  assert.equal(await ev.eval(`return ArrayCount(XQuery("for $c in cost_centers where $c/id = ${id} return $c/Fields('id')"));`), 0n);
  await exec("docker", ["exec", container, "mkdir", remote]);
  deployed = true;
  await mkdir(dir, { recursive: true });
  await writeFile(join(local, "package.json"), '{"name":"btc-acceptance","version":"1.0.0"}');
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  await config(base);
  await writeFile(file, nameXml("A"));
  assert.equal(await apply("--dry-run"), "would_create");
  await assert.rejects(() => apply(), /HTTP 404/);
  await deploy(nameXml("A"));
  assert.equal(await apply("--dry-run"), "would_create");
  await config({ username, password: randomUUID() });
  await assert.rejects(() => apply(), /401/);
  await config(base);
  const invalid = await fetch("http://127.0.0.1:" + proxy.address().port + "/api/boristype/v1/objects/apply", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64") },
    body: JSON.stringify({ objectType: "cost_center", id, dryRun: true, xml: nameXml("A"), actor }),
  });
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
  await deploy(nameXml("B"));
  await assert.rejects(() => apply(), /403/);
  assert.deepEqual(await audit(), a);
  await editRole("admin");
  assert.equal(await apply("--dry-run"), "would_update");
  assert.deepEqual(await audit(), a);
  assert.equal(await apply(), "updated");
  const b = await audit();
  assert.deepEqual([b.name, b.createdBy, b.createdLogin, b.editedBy, b.editedLogin], ["B", actor, username, accountId, other.username]);
  await writeFile(file, nameXml("local"));
  assert.equal(await apply("--dry-run"), "would_update");
  await assert.rejects(() => apply(), /HTTP 409/);
  await deploy("<cost_center><doc_info><creation><user_login>invalid</user_login></creation></doc_info></cost_center>");
  await assert.rejects(
    () => apply(),
    (e) => {
      const receipt = JSON.parse(e.stdout);
      return receipt.ok === false && receipt.error.includes("doc_info") && receipt.writeStatus === "not_attempted";
    },
  );
  assert.deepEqual(await audit(), b);
  await editRole("read_only");
  await deploy(nameXml("revoked"));
  await assert.rejects(() => apply(), /403/);
  assert.deepEqual(await audit(), b);
  await config(base);
  await deploy(nameXml("B"));
  assert.equal(await apply(), "unchanged");
  assert.deepEqual(await audit(), b);
  assert.ok(paths.length > 8);
  assert.ok(paths.every(([method, url]) => method === "POST" && url === "/api/boristype/v1/objects/apply"));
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
  console.log(
    paths.length +
      " direct object requests. A created, B updated, creator retained. Preview, unchanged, mismatched declaration, doc_info and role revocation preserved audit.",
  );
} finally {
  try {
    if (created) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${id}")));return true;`);
    if (accountId) await ev.eval(`DeleteDoc(UrlFromDocID(Int("${accountId}")));return true;`);
  } finally {
    await ev.close();
    if (deployed) await exec("docker", ["exec", container, "rm", "-r", remote]);
    proxy.closeAllConnections();
    if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
    await rm(local, { recursive: true, force: true });
  }
}
