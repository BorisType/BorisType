// Opt-in on a disposable Linux HCM node. Never reads pre-existing log content.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { WshcmApi, WshcmClient } from "@boristype/ws-client";
import { localStand } from "./stand.mjs";

for (const transport of ["soap", "kestrel"])
  test(transport + " log ranges and rotation", { timeout: 30000 }, async (t) => {
    const stand = localStand();
    const baseline = stand.evaluators();
    const sdk = new WshcmClient({
      host: stand.host,
      port: 80,
      overHttps: false,
      username: process.env.WSHCM_E2E_USERNAME,
      password: process.env.WSHCM_E2E_PASSWORD,
      transport,
      transportInstall: "manual",
    });
    const evaluator = sdk.createEvaluator();
    const { logs } = new WshcmApi(evaluator);
    const { client, transport: stdio } = stand.createClient({ args: ["--transport", transport, "--transport-install", "manual"] });
    const category = "bt_" + randomUUID();
    const name = category + "_2026-12-16.log";
    const newer = category + "_2026-12-17.log";
    const link = category + "_link.log";
    const path = (file) => "/WebsoftServer/Logs/" + file;
    const write = (file, input) => execFileSync("docker", ["exec", "-i", stand.container, "tee", path(file)], { input, timeout: 5000 });
    t.after(async () => {
      await client.close();
      await evaluator.close();
      for (const file of [name, newer, link]) if (stand.exists(path(file))) stand.exec("unlink", path(file));
      assert.deepEqual(stand.evaluators(), baseline);
    });
    await sdk.initialize();
    if (transport === "soap") await evaluator.initialize();
    await client.connect(stdio);
    write(name, "\uFEFF" + "中".repeat(44000) + "\r\nAuthorization: Bearer synthetic\r\nПривет\r\n");
    stand.exec("ln", "-s", path(name), path(link));
    const call = (file) => client.callTool({ name: "wshcm_read_log", arguments: { name: file } });
    assert.equal((await call(link)).isError, true);
    const response = await call(name);
    assert.notEqual(response.isError, true);
    const result = JSON.parse(response.content[0].text);
    assert.equal(result.omitted, true);
    assert.deepEqual(result.lines, ["[redacted]", "Привет"]);
    const stop = new AbortController();
    const stream = logs.follow({ name }, stop.signal);
    assert.deepEqual((await stream.next()).value.lines, result.lines);
    write(name, "small\n");
    assert.equal((await stream.next()).value.rotation, "truncated");
    write(name, "other\n");
    assert.equal((await stream.next()).value.rotation, "replaced");
    write(newer, "tomorrow\n");
    const next = (await stream.next()).value;
    assert.equal(next.rotation, "date");
    assert.deepEqual(next.lines, ["tomorrow"]);
    stop.abort();
    assert.equal((await stream.next()).done, true);
  });
