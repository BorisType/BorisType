// Opt-in acceptance on a disposable HCM node with Basic portal authentication and the current Kestrel component.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WshcmClient } from "../../build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD to a disposable HCM node and administrator.");
const port = Number(process.env.WSHCM_PORT || 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const client = new WshcmClient({ transportInstall: "manual", host, port, overHttps, username, password });
const ev = client.createEvaluator();
const evaluate = async (script) => JSON.parse(await ev.eval(script));
const tag = "btc_lpe_" + randomUUID().replaceAll("-", "");
const sourceCode = tag + "_source";
const orphanCode = tag + "_orphan";
const deniedCode = tag + "_denied";
const originalName = "Проверка страницы LPE";
const local = await mkdtemp(join(tmpdir(), "btc-lpe-"));
const cli = fileURLToPath(new URL("../../../bt-cli/build/index.js", import.meta.url));
const mcpEntry = fileURLToPath(new URL("../../../mcp-server/build/cli.js", import.meta.url));
const mcpRequire = createRequire(new URL("../../../mcp-server/package.json", import.meta.url));
const run = promisify(execFile);
const printableId = (id) => {
  assert.equal(typeof id, "string");
  assert.match(id, /^[1-9]\d*$/);
  return id;
};

async function portalCopy(id, code, name) {
  const res = await fetch(`${overHttps ? "https" : "http"}://${host}:${port}/lpapi.html`, {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64") },
    body: new URLSearchParams({ action: JSON.stringify({ action: "copy_web_mode", web_mode_id: id, web_mode: { code, name } }) }),
  });
  assert.equal(res.status, 200);
  return await res.json();
}

async function cliCopy(id, code, transport, name) {
  const args = [cli, "page-types", "copy", id, "--code", code, "--transport", transport, "--json"];
  if (name !== undefined) args.push("--name", name);
  const { stdout } = await run(process.execPath, args, { cwd: local, timeout: 60000 });
  return printableId(JSON.parse(stdout).id);
}

async function mcpCopy(id, code) {
  const { Client } = mcpRequire("@modelcontextprotocol/client");
  const { StdioClientTransport } = mcpRequire("@modelcontextprotocol/client/stdio");
  const mcp = new Client({ name: "lpe-copy-probe", version: "1" }, { supportedProtocolVersions: ["2025-11-25"] });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpEntry],
    env: { WSHCM_HOST: host, WSHCM_PORT: String(port), WSHCM_HTTPS: String(overHttps), WSHCM_USERNAME: username, WSHCM_PASSWORD: password },
    stderr: "pipe",
  });
  transport.stderr.resume();
  try {
    await mcp.connect(transport);
    const result = await mcp.callTool({ name: "wshcm_copy_page_type", arguments: { id, code } });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return printableId(result.structuredContent?.id ?? JSON.parse(result.content[0].text).id);
  } finally {
    await mcp.close();
  }
}

// Discover writes by the fixture's random codes, including overrides saved before a failure returning a page ID.
async function inventory() {
  return evaluate(`var ids = [];
    for (x in XQuery("for $x in web_modes where contains($x/code,'${tag}') return $x/Fields('id')")) ids.push(StrInt(x.id));
    for (x in XQuery("for $x in override_web_templates where contains($x/mode,'${tag}') return $x/Fields('id')")) ids.push(StrInt(x.id));
    for (x in XQuery("for $x in custom_web_templates where $x/code='${tag}' return $x/Fields('id')")) ids.push(StrInt(x.id));
    return EncodeJson(ids);`);
}

async function seed() {
  return evaluate(`
    function make(type) {
      var d=OpenNewDoc('x-local://wtv/wtv_'+type+'.xmd');
      d.BindToDb(); return d;
    }
    function setvar(t,key,value) { t.wvars.ObtainChildByKey(key).value=value; }
    var shared=make('custom_web_template'); shared.TopElem.code='${tag}'; shared.TopElem.name='Shared fixture'; shared.Save();
    var parent=make('override_web_template'); var child=make('override_web_template');
    for (d in [parent,child]) {
      d.TopElem.mode='${sourceCode}'; d.TopElem.custom_web_template_id=shared.DocID; d.TopElem.is_std=true;
    }
    parent.TopElem.code='parent'; child.TopElem.code='child'; child.TopElem.parent_id=parent.DocID;
    var dec=StrInt(child.DocID); var hex='0x'+StrHexInt(parent.DocID,16);
    setvar(parent.TopElem,'block_container.owt_id',dec);
    setvar(child.TopElem,'probe.refs',dec+'|'+hex);
    parent.Save(); child.Save();
    var orphan=make('override_web_template'); orphan.TopElem.mode='${orphanCode}'; orphan.TopElem.custom_web_template_id=shared.DocID; orphan.Save();
    var denied=make('web_mode'); denied.TopElem.code='${deniedCode}'; denied.TopElem.name='Private source';
    denied.TopElem.access.access_org_id=shared.DocID; denied.Save();
    var page=make('web_mode'); var t=page.TopElem; t.code='${sourceCode}'; t.name='${originalName}'; t.is_std=true;
    t.comment='LPE fixture'; t.placeholder_template_id=shared.DocID;
    var link=t.template_links.AddChild(); link.id='link'; link.source_template_id=parent.DocID; link.target_template_id=child.DocID;
    setvar(t,'webmode.local_vars',Base64Encode(hex)); setvar(t,'webmode.metrics',Base64Encode('0x'+StrHexInt(child.DocID,16)));
    page.Save();
    return EncodeJson({id:StrInt(page.DocID),custom:StrInt(shared.DocID),denied:StrInt(denied.DocID),actor:StrInt(tools.get_cur_user_id()), actorName:String(OpenDoc(UrlFromDocID(tools.get_cur_user_id())).TopElem.fullname)});`);
}

async function read(id) {
  return evaluate(`
    var t=OpenDoc(UrlFromDocID(Int('${printableId(id)}'))).TopElem; var blocks={}; var b,key,v;
    for (x in XQuery("for $x in override_web_templates where $x/mode = "+XQueryLiteral(t.code.Value)+" return $x/Fields('id')")) {
      b=OpenDoc(UrlFromDocID(x.id)).TopElem;
      key=b.code.Value; v=b.wvars.GetOptChildByKey(key=='parent'?'block_container.owt_id':'probe.refs');
      if(blocks.HasProperty(key)) throw 'Duplicate fixture block '+key;
      blocks.SetProperty(key,{id:StrInt(b.id),parent:(b.parent_id.HasValue?StrInt(b.parent_id):null),custom:StrInt(b.custom_web_template_id),
        ref:v.value.Value,standard:b.is_std.Value,hex:'0x'+StrHexInt(b.id,16)});
    }
    var link=t.template_links.GetChildByKey('link');
    return EncodeJson({id:StrInt(t.id),code:t.code.Value,name:t.name.Value,comment:t.comment.Value,placeholder:StrInt(t.placeholder_template_id),
      standard:t.is_std.Value,changed:t.changed.Value,blocks:blocks,
      links:[StrInt(link.source_template_id),StrInt(link.target_template_id)],managers:ArrayExtract(t.func_managers,'StrInt(This.person_id)'),managerNames:ArrayExtract(t.func_managers,'String(This.person_fullname)'),
      local:Base64Decode(t.wvars.GetChildByKey('webmode.local_vars').value),metrics:Base64Decode(t.wvars.GetChildByKey('webmode.metrics').value)});`);
}

async function originals(ids) {
  return evaluate(`var xml=[]; for (id in [${ids.map((id) => `Int('${printableId(id)}')`).join(",")}])
    xml.push(OpenDoc(UrlFromDocID(id)).TopElem.Xml); return EncodeJson(xml);`);
}

try {
  await client.initialize();
  await ev.initialize();
  await writeFile(
    join(local, "btconfig.properties"),
    Object.entries({ host, port, https: overHttps, username, password })
      .map(([k, v]) => k + "=" + v)
      .join("\n"),
    { mode: 0o600 },
  );
  assert.deepEqual(await inventory(), []);
  try {
    const src = await seed();
    const initial = await inventory();
    assert.equal(initial.length, 6);
    const source = await read(src.id);
    const before = await originals(initial);
    {
      const transport = "kestrel";
      const { parent, child } = source.blocks;
      const tree = JSON.parse(
        (await run(process.execPath, [cli, "page-types", "tree", src.id, "--transport", transport, "--json"], { cwd: local })).stdout,
      );
      assert.equal(tree.incomplete, false);
      assert.deepEqual(tree.blocks.find((b) => b.id === parent.id).children, [[child.id]]);
      assert.equal(tree.blocks.find((b) => b.id === child.id).templateId, src.custom);
      assert.deepEqual(
        tree.templates.map((t) => t.id),
        [src.custom],
      );
      assert.ok(tree.issues.some((i) => i.kind === "missing_zone"));
      const command = async (...args) =>
        JSON.parse(
          (await run(process.execPath, [cli, "objects", ...args, "--json", "--transport", transport], { cwd: local, timeout: 60000 }))
            .stdout,
        );
      await writeFile(join(local, "ids.txt"), [src.id, parent.id, src.custom].join("\n"));
      const { stdout } = await run(process.execPath, [cli, "packages", "check", "--ids", "ids.txt", "--json", "--transport", transport], {
        cwd: local,
        timeout: 60000,
      });
      const composition = JSON.parse(stdout);
      assert.ok(composition.missingIds.includes(child.id));
      assert.ok(composition.links.some((l) => l.basis === "member" && l.targetId === child.id && !l.included));
      assert.ok(composition.links.some((l) => l.basis === "member" && l.targetId === parent.id && l.included));
      assert.ok(composition.links.some((l) => l.basis === "wvar" && l.targetId === child.id && !l.included));
      assert.ok(composition.links.some((l) => l.basis === "mode" && l.targetId === src.id && l.included));
      assert.deepEqual(await originals(initial), before);
      const graph = await command("references", parent.id, "--depth", "2");
      assert.ok(graph.links.some((l) => l.basis === "wvar" && l.targetId === child.id));
      assert.ok(graph.links.some((l) => l.basis === "mode" && l.targetId === src.id));
      assert.ok(graph.cycles.some((c) => c.includes(parent.id) && c.includes(child.id)));
      const matches = await command("usages", parent.id, "--sources", child.id);
      assert.ok(matches.links.some((l) => l.field === "parent_id"));
      assert.deepEqual(matches.textMatches, [{ sourceId: child.id, sourceType: "override_web_template", field: "wvars/probe.refs" }]);
    }
    assert.equal(source.managers.includes(src.actor), false);
    const negative = async (fn) => {
      const prior = (await inventory()).sort();
      await fn();
      assert.deepEqual((await inventory()).sort(), prior);
    };
    assert.equal((await portalCopy(src.denied, tag + "_unreadable")).error, 401);
    assert.equal((await portalCopy(src.id, orphanCode)).error, 2);
    const candidates = [
      [
        "portal",
        undefined,
        async (code) => {
          const result = await portalCopy(src.id, code);
          assert.equal(result.error, 0, result.error_text);
          assert.equal(typeof result.web_mode.id, "string");
          return BigInt(result.web_mode.id).toString();
        },
      ],
      ["renamed", "Новое имя 🌍 Kestrel", (code, name) => cliCopy(src.id, code, "kestrel", name)],
      ["kestrel", undefined, (code, name) => cliCopy(src.id, code, "kestrel", name)],
      ["mcp", undefined, (code) => mcpCopy(src.id, code)],
    ];
    for (const [label, name, copy] of candidates) {
      const code = tag + "_" + label;
      const prior = await inventory();
      const id = await copy(code, name);
      const after = await read(id);
      assert.equal(after.id, id);
      assert.equal(after.code, code);
      assert.equal(after.name, name ?? originalName);
      assert.equal(after.comment, source.comment);
      assert.equal(after.changed, true);
      assert.equal(after.standard, false);
      assert.equal(after.placeholder, src.custom);
      assert.deepEqual(after.managers, [src.actor]);
      assert.deepEqual(after.managerNames, [src.actorName]);
      assert.deepEqual(Object.keys(after.blocks).sort(), ["child", "parent"]);
      const { parent, child } = after.blocks;
      const added = [id, parent.id, child.id];
      assert.deepEqual((await inventory()).filter((candidate) => !prior.includes(candidate)).sort(), added.sort());
      assert.equal(parent.parent, null);
      assert.equal(child.parent, parent.id);
      assert.equal(parent.custom, src.custom);
      assert.equal(child.custom, src.custom);
      assert.equal(parent.standard, false);
      assert.equal(child.standard, false);
      assert.equal(parent.ref, child.id);
      assert.equal(child.ref, child.id + "|" + parent.hex);
      assert.deepEqual(after.links, [parent.id, child.id]);
      assert.equal(after.local, parent.hex);
      assert.equal(after.metrics, child.hex);
      assert.deepEqual(await originals(initial), before);
      console.log(label, id);
    }
    {
      const transport = "kestrel";
      for (const [id, code, expected] of [
        [src.id, sourceCode, "Conflict"],
        [src.id, tag + "_portal", "Conflict"],
        [src.id, orphanCode, "Conflict"],
        [src.denied, tag + "_unreadable", "AccessDenied"],
        [src.custom, tag + "_wrongtype", "InvalidSource"],
        ["bad-id", tag + "_invalid", "id"],
        [src.id, "", "code"],
        [src.id, tag + " bad", "code"],
      ]) {
        await negative(() =>
          assert.rejects(cliCopy(id, code, transport), (error) => {
            assert.equal(error.code, 1);
            const detail = JSON.parse(error.stderr.replace(/^restart_recommended:.*\n/gm, ""));
            if (expected === "id" || expected === "code") {
              assert.ok(detail.some((issue) => issue.path?.includes(expected)));
            } else {
              assert.equal(detail.error.code, expected);
              assert.equal(detail.writeStatus, "not_attempted");
            }
            return true;
          }),
        );
      }
    }
  } finally {
    const ids = await inventory();
    for (const id of ids) await evaluate(`DeleteDoc(UrlFromDocID(Int('${printableId(id)}')),true);return EncodeJson(true);`);
    assert.deepEqual(await inventory(), []);
  }
} finally {
  try {
    await ev.close();
  } finally {
    await rm(local, { recursive: true, force: true });
  }
}
