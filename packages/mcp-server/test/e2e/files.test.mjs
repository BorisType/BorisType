import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { localStand } from "./stand.mjs";

test("MCP CLI → stdio → SOAP → local HCM filesystem", { timeout: 180_000 }, async (t) => {
  const stand = localStand();
  const baseline = new Set(stand.evaluators());
  const { client, transport } = stand.createClient({ args: ["--transport", "soap"] });
  let ownedEvaluator;
  let closed = false;
  let failed = false;
  stand.exec("mkdir", "--", stand.directory);

  // Always remove only this run's unique directory. A cleanup failure fails the suite.
  t.after(async () => {
    const errors = [];
    try {
      if (!closed) await client.close();
      const added = stand.evaluators().filter((name) => !baseline.has(name));
      if (added.length) {
        // Exclusive access to the stand is required. Never remove an ambiguous set or a wildcard.
        if (ownedEvaluator && added.length === 1 && added[0] === ownedEvaluator) {
          stand.removeEvaluator(ownedEvaluator);
          t.diagnostic(`Fallback removed this run's leaked evaluator: ${ownedEvaluator}`);
        }
        throw new Error(`CLI left temporary evaluator(s): ${added.join(", ")}`);
      }
      t.diagnostic("Evaluator cleanup confirmed by independent filesystem inspection");
    } catch (error) {
      errors.push(error);
    }
    try {
      stand.exec("rm", "-r", "--", stand.directory);
      assert.equal(stand.exists(stand.directory), false, "Fixture directory must be removed");
      t.diagnostic("Fixture directory cleanup confirmed");
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "E2E cleanup failed");
  });

  const hashes = Object.fromEntries(
    ["file-operation.bs"].map((name) => [
      name,
      createHash("sha256")
        .update(readFileSync(new URL(`../../../ws-client/resources/${name}`, import.meta.url)))
        .digest("hex"),
    ]),
  );
  t.diagnostic(
    JSON.stringify({
      image: stand.image,
      imageId: stand.imageId,
      carrier: "CLI/stdio/SOAP/C-runtime/DotNetCoreHost",
      hashes,
    }),
  );
  await client.connect(transport, { timeout: 35_000 });

  /** Stop issuing native calls after the first failure; HTTP timeout does not cancel C execution. */
  async function check(name, callback) {
    await t.test(name, { skip: failed ? "Earlier failure; native series stopped" : false }, async () => {
      try {
        await callback();
      } catch (error) {
        failed = true;
        throw error;
      }
    });
  }
  async function call(name, args) {
    return client.callTool({ name, arguments: args }, { timeout: 35_000 });
  }
  async function text(name, args) {
    const result = await call(name, args);
    assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    return name === "wshcm_read_file" ? JSON.parse(result.content[0].text).content : result.content[0].text;
  }

  await check("real CLI initializes and lists only implemented tools", async () => {
    assert.equal(client.getServerVersion().name, "boristype-wshcm");
    const { tools } = await client.listTools({}, { timeout: 5_000 });
    assert.deepEqual(
      tools.map(({ name }) => name).sort(),
      [
        "wshcm_copy_object",
        "wshcm_copy_page_type",
        "wshcm_create_directory",
        "wshcm_delete_file",
        "wshcm_edit_file",
        "wshcm_edit_page_tree",
        "wshcm_get_file_info",
        "wshcm_list_directory",
        "wshcm_move_file",
        "wshcm_page_cache",
        "wshcm_read_file",
        "wshcm_search_files",
        "wshcm_write_file",
        "wshcm_xquery",
        "wshcm_get_form",
        "wshcm_get_custom_field_definitions",
        "wshcm_get_object",
        "wshcm_get_object_references",
        "wshcm_get_object_usages",
        "wshcm_list_logs",
        "wshcm_read_log",
        "wshcm_list_object_data_types",
        "wshcm_list_object_types",
        "wshcm_delete_object",
        "wshcm_run_agent",
        "wshcm_save_object",
        "wshcm_runtime_status",
        "wshcm_execute",
        "wshcm_get_system_info",
        "wshcm_patch_object",
        "wshcm_pull_object",
        "wshcm_patch_custom_field_definitions",
        "wshcm_check_package_dependencies",
        "wshcm_list_package_schemas",
        "wshcm_get_package_schema",
        "wshcm_get_page_tree",
        "wshcm_save_package_schema",
        "wshcm_delete_package_schema",
        "wshcm_diff_object",
        "wshcm_document_cache",
        "wshcm_add_package_objects",
        "wshcm_remove_package_objects",
        "wshcm_export_package",
        "wshcm_inspect_package",
        "wshcm_inspect_resource",
        "wshcm_import_package",
        "wshcm_get_package_operation",
      ].sort(),
    );
  });

  await check("bundled runtime is installed, loaded and independently hash-verified", async () => {
    try {
      t.diagnostic(JSON.stringify({ runtime: await stand.runtime(client) }));
    } finally {
      const added = stand.evaluators().filter((name) => !baseline.has(name));
      if (added.length === 1) ownedEvaluator = added[0];
    }
    assert.ok(ownedEvaluator, "Expected exactly one new CLI evaluator; use an exclusive stand");
  });

  await check("empty directory lists as an empty JSON array", async () => {
    assert.deepEqual(JSON.parse(await text("wshcm_list_directory", { path: stand.url })), []);
  });

  const cases = [
    ["empty.txt", ""],
    ["whitespace.txt", "  \t\r\n  \n"],
    ["spaces.txt", "  x  "],
    ["line-endings.txt", "a\r\nb\rc\n  "],
    ["numeric.txt", "000123"],
    ["exponent.txt", "1e3"],
    ["boolean.txt", "false"],
    ["unicode.txt", "Привет 👋 中文 é\n"],
    ["escaped.txt", "<tag a=\"quoted\">& ' \\ ${path} $& $` $' $$ &#13; &#32;</tag>\r\nend\r\n"],
  ];
  for (const [name, content] of cases) {
    await check(`read independently seeded UTF-8 bytes: ${name}`, async () => {
      stand.seed(name, content);
      assert.equal(await text("wshcm_read_file", { path: stand.url + name }), content);
    });
    await check(`write and overwrite match independent UTF-8 bytes: ${name}`, async () => {
      const path = stand.url + `written-${name}`;
      await text("wshcm_write_file", { path, content: "stale longer content to be truncated" });
      const snapshot = JSON.parse((await call("wshcm_read_file", { path })).content[0].text);
      await text("wshcm_write_file", { path, content, mode: "overwrite", readToken: snapshot.readToken });
      // The managed replacement preserves the established write tool UTF-8 BOM contract.
      assert.deepEqual(stand.readBytes(`written-${name}`), Buffer.from(`\uFEFF${content}`, "utf8"));
      assert.equal(await text("wshcm_read_file", { path }), content);
    });
  }

  await check("quoted, dollar and Unicode filename survives all four tools", async () => {
    const name = "quote'-$&-${path}-Привет.txt";
    const path = stand.url + name;
    const content = "literal filename and contents";
    await text("wshcm_write_file", { path, content });
    assert.deepEqual(stand.readBytes(name), Buffer.from(`\uFEFF${content}`));
    assert.equal(await text("wshcm_read_file", { path }), content);
    const entries = JSON.parse(await text("wshcm_list_directory", { path: stand.url }));
    assert.ok(entries.some((entry) => entry.name === name && entry.isDirectory === false));
    await text("wshcm_delete_file", { path });
    assert.equal(stand.exists(`${stand.directory}/${name}`), false);
  });

  await check("listing distinguishes files and directories without returning descendants", async () => {
    stand.exec("mkdir", "--", `${stand.directory}/folder`);
    stand.seed("folder/child.txt", "child");
    const entries = JSON.parse(await text("wshcm_list_directory", { path: stand.url }));
    const expected = cases.flatMap(([name]) => [
      { name, isDirectory: false },
      { name: `written-${name}`, isDirectory: false },
    ]);
    expected.push({ name: "folder", isDirectory: true });
    const sorted = (items) => items.sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(sorted(entries), sorted(expected));
  });

  await check("delete is visible independently and the next read is a tool error", async () => {
    const name = "to-delete.txt";
    stand.seed(name, "delete me");
    await text("wshcm_delete_file", { path: stand.url + name });
    assert.equal(stand.exists(`${stand.directory}/${name}`), false);
    const result = await call("wshcm_read_file", { path: stand.url + name });
    assert.equal(result.isError, true);
  });

  await check("schema rejects invalid arguments and connection remains usable", async () => {
    const result = await call("wshcm_read_file", { path: 123 });
    assert.equal(result.isError, true);
    assert.equal(await text("wshcm_read_file", { path: stand.url + "numeric.txt" }), "000123");
  });

  await check("normal stdio EOF removes the CLI evaluator", async () => {
    await client.close();
    closed = true;
    assert.deepEqual(
      stand.evaluators().filter((name) => !baseline.has(name)),
      [],
    );
  });

  for (const signal of ["SIGTERM", "SIGINT"]) {
    await check(`CLI uses no evaluator before ${signal} plus EOF`, async () => {
      const { client: signalClient, transport: signalTransport } = stand.createClient({ args: ["--transport", "soap"] });
      try {
        await signalClient.connect(signalTransport, { timeout: 35_000 });
        assert.deepEqual(stand.evaluators(), [...baseline]);
        const stopped = new Promise((resolve) => {
          signalClient.onclose = resolve;
        });
        process.kill(signalTransport.pid, signal);
        await signalClient.close();
        await stopped;
      } finally {
        await signalClient.close();
        assert.deepEqual(stand.evaluators(), [...baseline], "An unused CLI must leave the evaluator inventory unchanged");
      }
    });
  }
});
