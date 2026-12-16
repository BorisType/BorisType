// Opt-in on a disposable standalone Linux HCM node with the matching Kestrel generation.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { localStand } from "./stand.mjs";

for (const mode of ["soap", "kestrel"])
  test(mode + " distinguishes agent launch, thread end and outcome", { timeout: 45000 }, async (t) => {
    const stand = localStand();
    const baseline = stand.evaluators();
    const { client, transport } = stand.createClient({ args: ["--transport", mode, "--transport-install", "manual"] });
    async function call(name, args) {
      const response = await client.callTool({ name: "wshcm_" + name, arguments: args });
      assert.notEqual(response.isError, true, name);
      return JSON.parse(response.content[0].text);
    }
    await client.connect(transport);
    const category = "bt_" + crypto.randomUUID().replaceAll("-", "");
    const agentCode = `var runId=Param.GetOptProperty("runId","missing");
var state=Param.GetOptProperty("kind","normal");
var event="id="+runId+" thread="+StrInt(ActiveThread.UniqueThreadId);
if(state=="slow")Sleep(1400);
if(state=="fail"){ LogEvent("${category}",event+" failed");throw "simulated agent failure"; }
LogEvent("${category}",event+" completed");`;

    const execute = async (code) => (await call("execute", { code })).value;
    const query = "for $a in server_agents where $a/code = '" + category + "' return $a/Fields('id')";
    const clean = async () =>
      execute(`
    EnableLog("${category}",false);
    var rows=ArraySelectAll(XQuery("${query}"));
    if(ArrayCount(rows)>1)throw 'Unexpected duplicate';
    if(ArrayCount(rows)==1){
        var d=OpenDoc(UrlFromDocID(rows[0].id.Value));
        if(d.TopElem.Name!='server_agent'||d.TopElem.code!='${category}'||d.TopElem.name!='${category}')throw 'Unexpected fixture';
        DeleteDoc(d.Url);
    }
    return ArrayCount(XQuery("${query}"));
`);
    t.after(async () => {
      try {
        assert.equal(await clean(), 0);
        for (const file of (await call("list_logs", { prefix: category + "_" })).names) stand.exec("unlink", "/WebsoftServer/Logs/" + file);
      } finally {
        await client.close();
        assert.deepEqual(stand.evaluators(), baseline);
      }
    });
    const id = await execute(`if(ArrayCount(XQuery("${query}"))!=0)throw 'duplicate';EnableLog("${category}",true);
var d=OpenNewDoc('x-local://wtv/wtv_server_agent.xmd');d.BindToDb(DefaultDb);var a=d.TopElem;
a.name='${category}';a.code='${category}';a.trigger_type='never';a.type='code';a.exec_code.code_type='js';a.exec_code.code_text=${JSON.stringify(agentCode)};a.run_code=a.exec_code.code_text;
var p=a.wvars.AddChild();p.name='runId';p.value='base';
p=a.wvars.AddChild();p.name='kind';p.value='normal';
d.Save();return StrInt(d.DocID);`);

    assert.match(id, /^[1-9]\d+$/);
    const threads = new Set();
    for (const [kind, args, status] of [
      ["normal", { mode: "sync" }, "ended"],
      ["fail", { mode: "sync" }, "ended"],
      ["slow", { mode: "sync", waitTimeoutMs: 100 }, "wait_timeout"],
      ["normal", { mode: "async" }, "accepted"],
    ]) {
      const runId = crypto.randomUUID();
      const receipt = await call("run_agent", { agentId: id, params: { runId, kind }, ...args });
      assert.equal(receipt.status, status);
      assert.match(receipt.threadId, /^[1-9]\d+$/);
      assert.ok(!threads.has(receipt.threadId));
      threads.add(receipt.threadId);
      if (kind === "slow") {
        const raw = await execute(`return tools.spxml_unibridge.Object.provider.GetUserData("ag_info_${id}");`);
        const info = JSON.parse(raw, (key, value, context) => (key === "UniqueId" ? context.source : value));
        assert.equal(info.UniqueId, receipt.threadId);
        assert.equal(info.status, 1);
      }
      const expected = `id=${runId} thread=${receipt.threadId} ${kind === "fail" ? "failed" : "completed"}`;
      const deadline = Date.now() + 6000;
      let found = false;
      while (!found && Date.now() < deadline) {
        await delay(150);
        for (const name of (await call("list_logs", { prefix: category + "_" })).names) {
          const page = await call("read_log", { name, contains: runId });
          if (!page.lines.length) continue;
          assert.equal(page.lines.length, 1);
          assert.ok(page.lines[0].endsWith(expected));
          found = true;
        }
      }
      assert.ok(found, kind + " marker missing");
    }
    assert.equal(await execute(`return tools.open_doc(Int("${id}")).TopElem.wvars.GetChildByKey("runId").value.Value;`), "base");
  });
