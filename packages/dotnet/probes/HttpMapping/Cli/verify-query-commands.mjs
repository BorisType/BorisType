// Opt-in on a disposable standalone HCM node with the Kestrel component installed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WshcmClient } from "../../../../ws-client/build/index.js";
import { directTestProxy } from "./direct-test-proxy.mjs";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set WSHCM_HOST, WSHCM_USERNAME and WSHCM_PASSWORD for the disposable node");
const port = Number(process.env.WSHCM_PORT || 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const control = new WshcmClient({ transport: "soap", host, port, overHttps, username, password });
const evaluator = control.createEvaluator();
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const run = promisify(execFile);
const cwd = await mkdtemp(join(tmpdir(), "btc-query-commands-"));
const tag = "btc_query_" + randomUUID().replaceAll("-", "");
const findAgent = `for $a in server_agents where $a/code = '${tag}' return $a/Fields('id')`;
const proxy = await directTestProxy({ host, port, overHttps }, ["xquery", "agents/run", "custom-fields"]);

async function command(transport, args, stdin) {
  const target = transport === "soap" ? ["--host", host, "--port", String(port), ...(overHttps ? ["--https"] : [])] : [];
  const child = run(process.execPath, [cli, ...args, "--json", "--transport", transport, ...target], { cwd, timeout: 45000 });
  child.child.stdin.end(stdin);
  const { stdout } = await child;
  return JSON.parse(stdout);
}

let evaluatorAttempted = false;
let setupAttempted = false;
try {
  await writeFile(
    join(cwd, "btconfig.properties"),
    ["host=127.0.0.1", "port=" + proxy.port, "https=false", "username=" + username, "password=" + password].join("\n"),
    { mode: 0o600 },
  );
  await control.initialize();
  evaluatorAttempted = true;
  await evaluator.initialize();
  assert.equal(await evaluator.eval(`return ArrayCount(XQuery("${findAgent}"));`), 0n);
  setupAttempted = true;
  const id = await evaluator.eval(`
    var doc = OpenNewDoc('x-local://wtv/wtv_server_agent.xmd');
    doc.BindToDb(DefaultDb);
    var agent = doc.TopElem;
    agent.code = '${tag}';
    agent.name = '${tag}';
    agent.type = 'code';
    agent.trigger_type = 'never';
    var param = agent.wvars.AddChild();
    param.name = 'note';
    param.value = 'baseline';
    doc.Save();
    return StrInt(doc.DocID);
  `);
  assert.match(id, /^[1-9][0-9]{0,19}$/);
  await writeFile(join(cwd, "agent.xq"), findAgent);
  const integers = "sql:SELECT n AS a, n AS b, n AS c, n AS d, n AS e, n AS f FROM generate_series(1,500) n ORDER BY n";
  const expectedRows = Array.from({ length: 500 }, (_, i) => Object.fromEntries([..."abcdef"].map((key) => [key, String(i + 1)])));
  for (const transport of ["soap", "kestrel"]) {
    const all = await command(transport, ["xquery", "--max-rows", "500"], integers);
    assert.deepEqual(all, { rows: expectedRows, returnedRows: 500, truncated: false, limitReason: null });
    const catalog = await command(transport, ["xquery", "--file", "agent.xq"]);
    assert.deepEqual(
      [catalog.rows.length, catalog.rows[0]?.id, catalog.returnedRows, catalog.truncated, catalog.limitReason],
      [1, id, 1, false, null],
    );
    const sql = await readFile(new URL("./test-queries/exact-integer.xq", import.meta.url), "utf8");
    const page = await command(transport, ["xquery", "--max-rows", "1"], sql);
    assert.deepEqual(page, { rows: [{ id: "9007199254740993" }], returnedRows: 1, truncated: true, limitReason: "rows" });
    if (transport === "kestrel") {
      const grouped = `sql:SELECT a.code, COUNT(*) AS n FROM dbo.server_agents a WHERE a.code = '${tag}' GROUP BY a.code`;
      assert.deepEqual((await command(transport, ["xquery"], grouped)).rows, [{ code: tag, n: "1" }]);
      const joined = `sql:SELECT a.id AS id FROM dbo.server_agents a INNER JOIN dbo.server_agents b ON a.id = b.id WHERE b.code = '${tag}' ORDER BY a.id`;
      const matches = await command(transport, ["xquery"], joined);
      assert.deepEqual(matches.rows, [{ id }]);
    }

    const agentArgs = ["agents", "run", id, "--object-id", id, "--object-ids", id, "--params", '{"note":"проверка"}'];
    const sync = await command(transport, [...agentArgs, "--wait", "5000"]);
    assert.match(sync.threadId, /^[1-9][0-9]{0,19}$/);
    assert.deepEqual(sync, { agentId: id, threadId: sync.threadId, status: "ended" });
    const accepted = await command(transport, agentArgs);
    assert.match(accepted.threadId, /^[1-9][0-9]{0,19}$/);
    assert.notEqual(accepted.threadId, sync.threadId);
    assert.deepEqual(accepted, { agentId: id, threadId: accepted.threadId, status: "accepted" });
    assert.equal(
      await evaluator.eval(
        `var d = OpenDoc(UrlFromDocID(Int('${id}'))); return d.TopElem.wvars.GetChildByKey('note').value.Value == 'baseline';`,
      ),
      true,
    );

    const options = ["custom-fields", "get", "subdivision"];
    const current = await command(transport, options);
    assert.match(current.revision, /^[a-f0-9]{64}$/);
    assert.deepEqual(current.scope, { objectType: "subdivision" });
    assert.ok(current.exists && !current.pages.some((page) => page.id === tag));
    const templates = await command(transport, ["custom-fields", "list", "subdivision", "--limit", "1"]);
    assert.deepEqual(templates.common, { fieldCount: current.fields.length, pageCount: current.pages.length });
    const operations = [{ op: "upsertPage", id: tag, set: { title: "CLI preview" } }];
    const preview = await command(transport, [
      "custom-fields",
      "patch",
      "subdivision",
      "--ops",
      JSON.stringify(operations),
      "--dry-run",
      "--if-match",
      current.revision,
    ]);
    assert.deepEqual([preview.dryRun, preview.changed, preview.writeStatus], [true, true, "not_attempted"]);
    assert.ok(preview.pages.some((page) => page.id === tag && page.title === "CLI preview"));
    const after = await command(transport, options);
    assert.equal(after.revision, current.revision);
    assert.ok(!after.pages.some((page) => page.id === tag));
    if (transport === "kestrel") {
      const formulaPreview = (formula) =>
        command(
          transport,
          ["custom-fields", "patch", "subdivision", "--dry-run", "--ops", "-"],
          JSON.stringify([{ op: "upsertField", name: tag, set: { type: "string", title: tag, defaultValueFormula: formula } }]),
        );
      const formula = "'" + tag + "'";
      const preview = await formulaPreview(formula);
      assert.equal(preview.fields.find((field) => field.name === tag)?.defaultValueFormula, formula);
      const patch = (operations, revision) =>
        command(transport, ["custom-fields", "patch", "subdivision", "--ops", "-", "--if-match", revision], JSON.stringify(operations));
      const added = await patch(
        [...operations, { op: "upsertField", name: tag, set: { type: "string", title: tag, defaultValueFormula: formula } }],
        current.revision,
      );
      try {
        assert.equal(added.writeStatus, "saved");
        const stored = await command("soap", options);
        assert.ok(stored.pages.some((page) => page.id === tag));
        assert.equal(stored.fields.find((field) => field.name === tag)?.defaultValueFormula, formula);
      } finally {
        const fresh = await command(transport, options);
        if (fresh.pages.some((page) => page.id === tag))
          await patch(
            [
              { op: "removeField", name: tag },
              { op: "removePage", id: tag },
            ],
            fresh.revision,
          );
      }
      assert.ok(!(await command("soap", options)).pages.some((page) => page.id === tag));
    }
    console.log(`${transport}: catalog and SQL rows, agent accepted/ended, common field list/read/unchanged preview verified.`);
  }
  console.log(`${proxy.verify()} direct requests for queries, agents and custom fields`);
} finally {
  try {
    if (setupAttempted) {
      const removed = await evaluator.eval(`
        var rows = ArraySelectAll(XQuery("${findAgent}"));
        if (ArrayCount(rows) > 1) throw 'Ambiguous test agent';
        if (ArrayCount(rows) == 1) {
          var doc = OpenDoc(UrlFromDocID(rows[0].id.Value));
          if (doc.TopElem.Name != 'server_agent' || doc.TopElem.code != '${tag}' || doc.TopElem.name != '${tag}') throw 'Unexpected test agent identity';
          DeleteDoc(doc.Url);
        }
        return ArrayCount(XQuery("${findAgent}"));
      `);
      assert.equal(removed, 0n, "Check temporary agent cleanup");
    }
  } finally {
    try {
      if (evaluatorAttempted && !(await evaluator.close())) {
        console.error("Test evaluator cleanup unconfirmed");
        process.exitCode = 1;
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
      await proxy.close();
    }
  }
}
