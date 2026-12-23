import { kestrelServer } from "./kestrel-server.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const exec = promisify(execFile);

async function fixture(t, reply) {
  const calls = [];
  const server = kestrelServer((input) => {
    calls.push(input);
    return reply(calls.length);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const run = (args, stdin, cwd) => {
    const promise = exec(
      process.execPath,
      [cli, ...args, "--transport", "kestrel", "--host", "127.0.0.1", "--port", String(server.address().port)],
      { cwd },
    );
    promise.child.stdin.end(stdin);
    return promise;
  };
  return { run, calls };
}

test("exec writes a value or a script error to stdout and sets the exit code", async (t) => {
  const { run } = await fixture(t, (call) => {
    return call === 1
      ? { ok: true, value: { integer: "-9007199254740993" } }
      : { ok: false, error: { phase: "execution", message: JSON.stringify("Native failure") } };
  });
  const dir = await mkdtemp(join(tmpdir(), "btc-exec-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "script.bs");
  await writeFile(script, 'return Int("-9007199254740993");');
  assert.deepEqual(JSON.parse((await run(["exec", script])).stdout), { ok: true, value: "-9007199254740993" });
  await writeFile(script, 'throw "Native failure";');
  await assert.rejects(run(["exec", script]), (err) => {
    assert.equal(err.code, 1);
    assert.deepEqual(JSON.parse(err.stdout), { ok: false, error: { phase: "execution", message: "Native failure" } });
    return true;
  });
});

test("exec rejects empty and oversized scripts before Kestrel initialization", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "btc-exec-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "script.bs");
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(401).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const code of ["", "Я".repeat(32769)]) {
    await writeFile(script, code);
    await assert.rejects(
      exec(process.execPath, [
        cli,
        "exec",
        script,
        "--transport",
        "kestrel",
        "--host",
        "127.0.0.1",
        "--port",
        String(server.address().port),
      ]),
      (error) => error.code === 1 && /invalid input/i.test(error.stderr),
    );
  }
  assert.deepEqual(requests, []);
});

test("xquery reads UTF-8 files or stdin and preserves exact rows and truncation metadata", async (t) => {
  const { run, calls } = await fixture(t, () => ({
    rows: [{ integer: "9007199254740993" }],
    returnedRows: 1,
    truncated: true,
    limitReason: "rows",
  }));
  const query = "sql:SELECT 'строка'\r\n";
  const dir = await mkdtemp(join(tmpdir(), "btc-query-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "query.txt");
  await writeFile(path, "\uFEFF" + query);
  const response = await run(["xquery", "--file", path, "--max-rows", "1", "--json"]);
  assert.deepEqual(JSON.parse(response.stdout), { rows: ["9007199254740993"], returnedRows: 1, truncated: true, limitReason: "rows" });
  assert.equal(response.stderr, "");
  const human = await run(["xquery", "--max-rows", "1"], query);
  assert.match(human.stdout, /9007199254740993/);
  assert.match(human.stdout, /truncated/i);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((script) => script.query === query));
});

test("agents run preserves exact contexts, maps wait to sync and reports uncertain dispatch without replay", async (t) => {
  const id = "9007199254740993";
  const { run, calls } = await fixture(t, (n) => {
    if (n < 3) return { agentId: id, status: n === 1 ? "accepted" : "wait_timeout", threadId: "2021440872888725827" };
  });
  const args = ["agents", "run", id, "--json"];
  assert.deepEqual(JSON.parse((await run(args)).stdout), { agentId: id, status: "accepted", threadId: "2021440872888725827" });
  assert.deepEqual(
    JSON.parse((await run([...args, "--wait", "18", "--object-id", id, "--object-ids", id, "2", "--params", '{"note":"test"}'])).stdout),
    {
      agentId: id,
      status: "wait_timeout",
      threadId: "2021440872888725827",
    },
  );
  await assert.rejects(run(args), (err) => err.code === 1 && err.stdout === "" && /unknown/i.test(err.stderr));
  assert.deepEqual(calls[1], {
    agentId: id,
    mode: "sync",
    waitTimeoutMs: 18,
    objectId: id,
    objectsIds: id + ";2",
    params: [{ name: "note", value: "test" }],
  });
  assert.equal(calls.length, 3);
});

test("custom-fields lists templates and checks a same-scope revision before sending one ordered preview", async (t) => {
  const id = "9007199254740993";
  const scope = { objectType: "request_type", templateId: id };
  const snapshot = { url: "x-local://wt_data/lists/wtv_custom_templates.xml", xml: "<custom_templates/>" };
  const definition = { exists: true, fields: [], pages: [{ id: "main", title: "Main", accessRole: "admin" }], fieldTypes: [] };
  const get = { ok: true, snapshot, definition };
  const listing = {
    objectType: "request",
    common: null,
    templateType: "request_type",
    templateSelector: "request_type_id",
    offset: 1,
    limit: 1,
    total: 2,
    templates: [{ templateId: id, title: "Тип заявки", fieldCount: 0, pageCount: 0 }],
  };
  const operations = [
    { op: "upsertPage", id: "details", set: { title: "Детали" } },
    { op: "removePage", id: "details" },
  ];
  const responses = [{ ok: true, listing }, get, get, get, { ...get, changed: false, writeStatus: "not_attempted" }];
  const { run, calls } = await fixture(t, (n) => responses[n - 1]);
  const list = await run(["custom-fields", "list", "request", "--offset", "1", "--limit", "1"]);
  assert.match(list.stdout, /9007199254740993/);
  assert.match(list.stdout, /Тип заявки/);
  const args = ["request_type", "--template-id", id, "--json"];
  const read = JSON.parse((await run(["custom-fields", "get", ...args])).stdout);
  assert.deepEqual(read.scope, scope);
  assert.match(read.revision, /^[0-9a-f]{64}$/);
  const patch = ["custom-fields", "patch", ...args, "--ops", JSON.stringify(operations), "--dry-run"];
  await assert.rejects(
    run([...patch, "--if-match", "0".repeat(64)]),
    (err) => err.code === 1 && err.stdout === "" && /revision/i.test(err.stderr),
  );
  const preview = await run(
    ["custom-fields", "patch", "request_type", "--template-id", id, "--ops", "-", "--dry-run", "--if-match", read.revision],
    JSON.stringify(operations),
  );
  assert.match(preview.stdout, /Preview.*not_attempted/);
  assert.match(preview.stdout, /accessRole = "admin"/);
  const requests = calls;
  assert.deepEqual(
    requests.map((request) => request.operation),
    ["list", "get", "get", "get", "patch"],
  );
  assert.deepEqual(requests[0], { operation: "list", objectType: "request", offset: 1, limit: 1 });
  assert.deepEqual(requests[4], { operation: "patch", scope, operations, expected: snapshot, dryRun: true });
});

test("custom-fields XML pull and apply preserve template IDs, text, ordering and registry revisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "btc-fields-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = "9007199254740993";
  const scope = { objectType: "request_type", templateId: id };
  const snapshot = { url: "x-local://wt_data/lists/wtv_custom_templates.xml", xml: "<custom_templates/>" };
  const page = { title: "Основное", accessGroupId: id };
  const field = {
    title: "  R&D <1>\r\n",
    pageId: "p",
    type: "combo",
    options: ["01", "false"],
    required: false,
    showOnPortal: true,
    catalog: null,
    defaultValueFormula: 'return "Пример";',
    visibilityConditions: [{ field: "code", operator: "eq", values: ["1", "2"] }],
  };
  const definition = { exists: true, fields: [{ name: "x", ...field }], pages: [{ id: "p", ...page }], fieldTypes: [] };
  const { run, calls } = await fixture(t, (n) => ({
    ok: true,
    snapshot,
    definition,
    ...(n === 5 ? { changed: false, writeStatus: "not_attempted" } : {}),
  }));
  const pull = ["custom-fields", "pull", scope.objectType, "--template-id", id, "--json"];
  const path = join(root, "custom-fields", "request_type", id + ".xml");
  const saved = JSON.parse((await run(pull, undefined, root)).stdout);
  assert.equal(saved.file.path, path);
  const xml = await readFile(path, "utf8");
  assert.match(xml, /<request_type>[\s\S]*<id>9007199254740993<\/id>/);
  assert.match(xml, /<sheet_id>p<\/sheet_id>/);
  await assert.rejects(run(pull, undefined, root), (err) => /exists/i.test(err.stderr));
  const apply = ["custom-fields", "apply", path, "--json", "--dry-run", "--if-match"];
  await assert.rejects(run([...apply, "0".repeat(64)], undefined, root), (err) => /revision/i.test(err.stderr));
  const result = JSON.parse((await run([...apply, saved.revision], undefined, root)).stdout);
  assert.equal(result.dryRun, true);
  assert.deepEqual(
    calls.map((x) => x.operation),
    ["get", "get", "get", "get", "patch"],
  );
  assert.deepEqual(calls.at(-1), {
    operation: "patch",
    scope,
    expected: snapshot,
    dryRun: true,
    operations: [
      { op: "upsertPage", id: "p", set: page },
      { op: "upsertField", name: "x", set: field },
    ],
  });
});

test("a field ignore marker retires a scope without contacting HCM, trash stays object-only", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "btc-ignore-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "custom-fields/request_type");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "42.xml");
  const { run, calls } = await fixture(t, () => assert.fail("unexpected HCM call"));
  const args = ["custom-fields", "apply", file, "--json", "--dry-run"];
  await writeFile(file, '<request_type bt-mode="ignore"/>');
  assert.equal(JSON.parse((await run(args, undefined, root)).stdout).status, "ignored");
  for (const invalid of ['<request_type bt-mode="trash"/>', '<request_type bt-mode="ignore"><fields/></request_type>']) {
    await writeFile(file, invalid);
    await assert.rejects(run(args, undefined, root));
  }
  assert.deepEqual(calls, []);
});

test("queries, agent parameters and ordered field operations reject invalid input locally", async () => {
  for (const [args, diagnostic] of [
    [["xquery", "--max-rows", "1001"], /maxRows|1.*1000/],
    [["agents", "run", "1", "--params", '{"undeclared":4}'], /params|expected string/i],
    [["custom-fields", "patch", "request", "--ops", '[{"op":"moveField","name":"a"}]'], /before or after/i],
  ]) {
    const promise = exec(process.execPath, [cli, ...args, "--port", "1", "--json"]);
    promise.child.stdin.end("sql:SELECT 1");
    await assert.rejects(promise, (err) => err.code === 1 && err.stdout === "" && diagnostic.test(err.stderr));
  }
});

test("custom-fields get returns a reusable scope for common definitions", async (t) => {
  const { run } = await fixture(t, () => ({
    ok: true,
    snapshot: { url: "x-local://wt_data/lists/wtv_custom_templates.xml", xml: "<custom_templates/>" },
    definition: { exists: false, fields: [], pages: [], fieldTypes: [] },
  }));
  const result = JSON.parse((await run(["custom-fields", "get", "subdivision", "--json"])).stdout);
  assert.deepEqual(result.scope, { objectType: "subdivision" });
});
