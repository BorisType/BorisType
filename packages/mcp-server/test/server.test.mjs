import { withReadyRuntime } from "../../ws-client/test/helpers/runtime-transport.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { Client, InMemoryTransport, ProtocolErrorCode } from "@modelcontextprotocol/client";
import { createServer } from "../build/index.js";

async function connect(t, evaluate = () => assert.fail("Unexpected evaluation")) {
  const server = createServer({
    client: { callMethod: () => assert.fail("File tools must use the DLL bridge") },
    evaluator: { eval: withReadyRuntime(evaluate) },
  });
  const client = new Client({ name: "mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const hash = "a".repeat(64);

test("MCP initialization advertises the installed package version", async (t) => {
  const client = await connect(t);
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(client.getServerVersion(), { name: "boristype-wshcm", version });
});
const wire = (body) => JSON.stringify(JSON.stringify(body));
const readBody = (content) => ({
  apiVersion: 2,
  content,
  sha256: hash,
  bom: false,
  startLine: 1,
  endLine: content.split(/\r\n|\r|\n/).length,
  totalLines: content.split(/\r\n|\r|\n/).length,
  startOffset: 0,
  endOffset: content.length,
  totalLength: content.length,
});

async function primed(t, evaluate, content = "abc") {
  let reading = true;
  const client = await connect(t, (script) => (reading ? wire(readBody(content)) : evaluate(script)));
  const result = await client.callTool({ name: "wshcm_read_file", arguments: { path } });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  reading = false;
  return { client, readToken: JSON.parse(result.content[0].text).readToken };
}

test("MCP advertises its implemented tools", async (t) => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    "wshcm_add_package_objects",
    "wshcm_check_package_dependencies",
    "wshcm_copy_object",
    "wshcm_copy_page_type",
    "wshcm_create_directory",
    "wshcm_delete_file",
    "wshcm_delete_object",
    "wshcm_delete_package_schema",
    "wshcm_diff_object",
    "wshcm_document_cache",
    "wshcm_edit_file",
    "wshcm_edit_page_tree",
    "wshcm_execute",
    "wshcm_export_package",
    "wshcm_get_custom_field_definitions",
    "wshcm_get_file_info",
    "wshcm_get_form",
    "wshcm_get_object",
    "wshcm_get_object_references",
    "wshcm_get_object_usages",
    "wshcm_get_package_operation",
    "wshcm_get_package_schema",
    "wshcm_get_page_tree",
    "wshcm_get_system_info",
    "wshcm_import_package",
    "wshcm_inspect_package",
    "wshcm_inspect_resource",
    "wshcm_list_directory",
    "wshcm_list_logs",
    "wshcm_list_object_data_types",
    "wshcm_list_object_types",
    "wshcm_list_package_schemas",
    "wshcm_move_file",
    "wshcm_page_cache",
    "wshcm_patch_custom_field_definitions",
    "wshcm_patch_object",
    "wshcm_pull_object",
    "wshcm_read_file",
    "wshcm_read_log",
    "wshcm_remove_package_objects",
    "wshcm_run_agent",
    "wshcm_runtime_status",
    "wshcm_save_object",
    "wshcm_save_package_schema",
    "wshcm_search_files",
    "wshcm_write_file",
    "wshcm_xquery",
  ]);
  assert.equal(tools.find(({ name }) => name === "wshcm_edit_file").annotations.idempotentHint, false);
  assert.equal(tools.find(({ name }) => name === "wshcm_patch_custom_field_definitions").annotations.destructiveHint, true);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object");
    if (tool.name === "wshcm_runtime_status") {
      assert.equal(tool.annotations.readOnlyHint, false);
      continue;
    }
    if (
      [
        "wshcm_list_logs",
        "wshcm_get_system_info",
        "wshcm_list_object_types",
        "wshcm_list_object_data_types",
        "wshcm_get_custom_field_definitions",
      ].includes(tool.name)
    ) {
      assert.equal(tool.annotations.readOnlyHint, true);
      continue;
    }
    if (tool.name.includes("package")) continue;
    assert.ok(
      tool.inputSchema.required.includes(
        {
          wshcm_get_form: "formUrl",
          wshcm_copy_object: "id",
          wshcm_copy_page_type: "code",
          wshcm_get_page_tree: "id",
          wshcm_pull_object: "id",
          wshcm_diff_object: "id",
          wshcm_edit_page_tree: "readToken",
          wshcm_delete_object: "id",
          wshcm_get_object: "id",
          wshcm_get_object_references: "id",
          wshcm_get_object_usages: "id",
          wshcm_patch_object: "readToken",
          wshcm_patch_custom_field_definitions: "revision",
          wshcm_save_object: "mode",
          wshcm_xquery: "query",
          wshcm_move_file: "source",
          wshcm_read_log: "name",
          wshcm_inspect_resource: "url",
          wshcm_page_cache: "id",
          wshcm_document_cache: "id",
          wshcm_execute: "code",
          wshcm_run_agent: "agentId",
        }[tool.name] ?? "path",
      ),
    );
  }
});

test("resource inspection warns about possible SQL hydration and shows only requested content", async (t) => {
  const client = await connect(t, () =>
    JSON.stringify({ node: "demo", logical: { status: "ok", data: "YWJj" }, physical: { status: "missing" } }),
  );
  const name = "wshcm_inspect_resource";
  const tool = (await client.listTools()).tools.find((t) => t.name === name);
  assert.equal(tool.annotations.readOnlyHint, false);
  const args = { url: "x-local://wt_data/demo.txt" };
  const call = async (a) => JSON.parse((await client.callTool({ name, arguments: a })).content[0].text);
  assert.equal((await call(args)).logical.content, undefined);
  assert.equal((await call({ ...args, includeContent: true })).logical.content, "abc");
});

test("cache tools inspect by default and preserve uncertain outcomes as structured errors", async (t) => {
  let calls = 0;
  const client = await connect(t, () => {
    if (++calls === 2) throw Error("lost response");
    return JSON.stringify({ id: "1", node: "wt", status: "inspected", code: "demo", useFcache: true, entries: [] });
  });
  const read = await client.callTool({ name: "wshcm_page_cache", arguments: { id: "1" } });
  assert.equal(JSON.parse(read.content[0].text).zone, "main");
  const failed = await client.callTool({ name: "wshcm_document_cache", arguments: { id: "1", refresh: true } });
  assert.equal(failed.isError, true);
  assert.equal(JSON.parse(failed.content[0].text).status, "unknown");
});

test("log tools use bounded file ranges, return a cursor and reject paths", async (t) => {
  const replies = [
    { kind: "directory", names: ["abc.log", "private.xml"] },
    { kind: "file", size: 4, modified: "now" },
    { data: Buffer.from("a\nb\n").toString("base64") },
  ];
  const client = await connect(t, () => JSON.stringify(replies.shift()));
  const call = async (name, args) => client.callTool({ name, arguments: args });
  const list = await call("wshcm_list_logs", {});
  assert.deepEqual(JSON.parse(list.content[0].text).names, ["abc.log"]);
  const read = await call("wshcm_read_log", { name: "abc.log", contains: "b" });
  const page = JSON.parse(read.content[0].text);
  assert.deepEqual(page.lines, ["b"]);
  assert.equal(page.next, 4);
  assert.equal((await call("wshcm_read_log", { name: "../abc.log" })).isError, true);
  assert.equal(replies.length, 0);
});

test("dependency reads have a bounded scope and never grant a write", async (t) => {
  const id = "9007199254740993";
  const answer = { sourceIds: [id], unreadableIds: [], fields: 3, bytes: 0, limited: false, more: false, links: [] };
  const client = await connect(t, () => JSON.stringify(JSON.stringify(answer)));
  for (const [name, args] of [
    ["wshcm_get_object_references", { id, depth: 2, maxObjects: 4 }],
    ["wshcm_get_object_usages", { id, sourceIds: [id] }],
  ]) {
    const response = await client.callTool({ name, arguments: args });
    assert.notEqual(response.isError, true);
    const page = JSON.parse(response.content[0].text);
    assert.deepEqual(page.scope.sourceIds, [id]);
    assert.equal("readToken" in page, false);
  }
});

test("unknown tools reject with a protocol error", async (t) => {
  const client = await connect(t);
  await assert.rejects(client.callTool({ name: "wshcm_unknown", arguments: {} }), { code: ProtocolErrorCode.InvalidParams });
});

test("run_agent returns the native wait receipt without replaying the launch", async (t) => {
  const agentId = "7349577710243911718";
  const receipt = { agentId, status: "wait_timeout", threadId: "2021440872888725827" };
  let calls = 0;
  const client = await connect(t, () => {
    calls++;
    return JSON.stringify(receipt);
  });
  const result = await client.callTool({
    name: "wshcm_run_agent",
    arguments: { agentId, mode: "sync", waitTimeoutMs: 100 },
  });
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), receipt);
  assert.equal(calls, 1);
});

const path = "x-local://wt/a$&'\\${other}.bs";
const content = "  001\r\n'quoted'\\\n${path}\nПривет";
for (const fixture of [
  { tool: "read_file", method: "ReadJson", input: {}, request: {}, body: readBody(content), json: readBody(content) },
  {
    tool: "write_file",
    method: "WriteJson",
    input: { content },
    request: { content, mode: "create" },
    body: { apiVersion: 2, bytesWritten: 44, sha256: hash },
    text: `File written: ${path}`,
  },
  {
    tool: "list_directory",
    method: "ListJson",
    input: {},
    request: {},
    body: { apiVersion: 2, entries: [{ name: "folder", isDirectory: true }] },
    json: [{ name: "folder", isDirectory: true }],
  },
  {
    tool: "delete_file",
    method: "DeleteJson",
    input: {},
    request: {},
    body: { apiVersion: 2, deleted: true },
    text: `File deleted: ${path}`,
  },
  {
    tool: "edit_file",
    method: "EditJson",
    input: { edits: [{ oldText: "a'\\${x}", newText: content }], dryRun: true, expectedSha256: hash },
    request: {
      edits: [{ oldText: "a'\\${x}", newText: content }],
      dryRun: true,
      expectedSha256: hash,
      allowedRanges: [{ start: 0, end: content.length }],
    },
    body: { apiVersion: 2, status: "dry_run", editsCount: 1, previousSha256: hash, sha256: hash, content },
    json: { apiVersion: 2, status: "dry_run", editsCount: 1, previousSha256: hash, sha256: hash, content },
  },
]) {
  test(`${fixture.tool} preserves the public result and executes the physical-path DLL ABI (${fixture.method})`, async (t) => {
    let calls = 0;
    const evaluate = async (script) =>
      runInNewContext(`(function () { ${script} })()`, {
        UrlToFilePath(url) {
          assert.equal(url, path);
          return "/server/physical";
        },
        EncodeJson: JSON.stringify,
        tools: {
          dotnet_host: {
            Object: {
              GetAssembly(name) {
                assert.equal(name, "BorisType.FileSystem.dll");
                return {
                  CallClassStaticMethod(type, method, args) {
                    calls++;
                    assert.equal(type, "BorisType.FileSystem.Files");
                    assert.equal(method, fixture.method);
                    assert.equal(args[0], "/server/physical");
                    assert.deepEqual(JSON.parse(args[1]), fixture.request);
                    return JSON.stringify(fixture.body);
                  },
                };
              },
            },
          },
        },
      });
    const { client, readToken } =
      fixture.tool === "edit_file" ? await primed(t, evaluate, content) : { client: await connect(t, evaluate) };
    const result = await client.callTool({
      name: `wshcm_${fixture.tool}`,
      arguments: { path, ...fixture.input, ...(readToken ? { readToken } : {}) },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    if (fixture.json) {
      const actual = JSON.parse(result.content[0].text);
      if (fixture.tool === "read_file") {
        assert.equal(typeof actual.readToken, "string");
        delete actual.readToken;
      }
      assert.deepEqual(actual, fixture.json);
    } else assert.equal(result.content[0].text, fixture.text);
    assert.equal(calls, 1);
  });
}

for (const content of ["", "\n\t", "  a\r\nb\rc\n  ", "\uFEFFabc"]) {
  test(`read accepts exact managed text without stripping a second BOM: ${JSON.stringify(content)}`, async (t) => {
    const client = await connect(t, async () => wire(readBody(content)));
    const result = await client.callTool({ name: "wshcm_read_file", arguments: { path } });
    assert.notEqual(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).content, content);
  });
}

const operations = [
  ["read_file", {}],
  ["write_file", { content: "x" }],
  ["list_directory", {}],
  ["delete_file", {}],
  ["edit_file", { edits: [] }],
];
for (const [name, extra] of operations) {
  for (const value of [undefined, 123, "not json", "null", JSON.stringify("{}"), wire({ apiVersion: 99 }), wire({ apiVersion: 2 })]) {
    test(`${name} rejects malformed or incompatible DLL payload ${String(value)}`, async (t) => {
      const { client, readToken } =
        name === "edit_file" ? await primed(t, async () => value) : { client: await connect(t, async () => value) };
      const result = await client.callTool({ name: `wshcm_${name}`, arguments: { path, ...extra, ...(readToken ? { readToken } : {}) } });
      assert.equal(result.isError, true);
    });
  }
  test(`${name} exposes structured DLL errors as tool errors`, async (t) => {
    const evaluate = async () => wire({ apiVersion: 2, error: { code: "AccessDenied", message: "Access denied" } });
    const { client, readToken } = name === "edit_file" ? await primed(t, evaluate) : { client: await connect(t, evaluate) };
    const result = await client.callTool({ name: `wshcm_${name}`, arguments: { path, ...extra, ...(readToken ? { readToken } : {}) } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /AccessDenied.*Access denied/);
  });
}

for (const [name, extra] of [
  ["read_file", { path: "file:///tmp" }],
  ["write_file", { content: "a\0b" }],
  ["write_file", { content: "中".repeat(400000) }],
  ["edit_file", { edits: [{ oldText: "", newText: "x" }] }],
  ["edit_file", { edits: [], expectedSha256: "bad" }],
  ["delete_file", { unknown: true }],
]) {
  test(`invalid ${name} input never reaches HCM: ${Object.keys(extra)}`, async (t) => {
    let calls = 0;
    const client = await connect(t, async () => {
      calls++;
      return wire(readBody(""));
    });
    const result = await client.callTool({ name: `wshcm_${name}`, arguments: { path, ...extra } });
    assert.equal(result.isError, true);
    assert.equal(calls, 0);
  });
}

test("edit error includes the failing patch number", async (t) => {
  const { client, readToken } = await primed(t, async () =>
    wire({ apiVersion: 2, error: { code: "EditAmbiguous", message: "More than one match", editIndex: 2 } }),
  );
  const result = await client.callTool({ name: "wshcm_edit_file", arguments: { path, edits: [], readToken } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Edit #2.*EditAmbiguous/);
});

test("missing DLL is reported clearly", async (t) => {
  const client = await connect(t, async () => {
    throw new Error("Cannot load BorisType.FileSystem.dll");
  });
  const result = await client.callTool({ name: "wshcm_read_file", arguments: { path } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /BorisType.FileSystem.dll/);
});

test("aggregate edit JSON budget is enforced before any evaluator call", async (t) => {
  let calls = 0;
  const { client, readToken } = await primed(t, async () => {
    calls++;
    return wire(readBody(""));
  });
  const edits = Array.from({ length: 100 }, () => ({ oldText: "a".repeat(90000), newText: "b" }));
  const result = await client.callTool({ name: "wshcm_edit_file", arguments: { path, edits, readToken } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Request JSON exceeds/);
  assert.equal(calls, 0);
});

test("page reads scope a single edit to a session, even after partial failure", async (t) => {
  const id = "9007199254740993";
  const tree = {
    id,
    code: "home",
    name: "Home",
    revision: hash,
    useFcache: true,
    blocks: [],
    templates: [],
    unreadableIds: [],
    limited: false,
  };
  const replies = [wire(tree), wire({ status: "partial", blockId: "987", savedIds: ["987"], deletedIds: [], error: "failed second save" })];
  const client = await connect(t, () => replies.shift());
  const read = await client.callTool({ name: "wshcm_get_page_tree", arguments: { id } });
  const { readToken } = JSON.parse(read.content[0].text);
  assert.ok(readToken);
  const edit = {
    name: "wshcm_edit_page_tree",
    arguments: { id, readToken, change: { action: "insert", templateId: "123", zone: "main" } },
  };
  const denied = await (await connect(t)).callTool(edit);
  assert.match(denied.content[0].text, /ReadRequired/);
  const result = await client.callTool(edit);
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).status, "partial");
  assert.match((await client.callTool(edit)).content[0].text, /ReadRequired/);
  assert.equal(replies.length, 0);
});

test("MCP diff requires a configured comparison server and never takes connection secrets from tool input", async (t) => {
  const client = await connect(t);
  for (const args of [{ againstNode: true }, { againstNode: true, host: "invalid.example" }, { xml: "<a/>", againstNode: true }]) {
    const response = await client.callTool({ name: "wshcm_diff_object", arguments: { id: "123", ...args } });
    assert.equal(response.isError, true);
  }
});
