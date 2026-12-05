// Opt-in on a disposable HCM node. All example documents stay in memory.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WshcmClient, WshcmApi } from "../../../../ws-client/build/index.js";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set the connection to a disposable HCM node");
const port = Number(process.env.WSHCM_PORT ?? 80);
const overHttps = process.env.WSHCM_HTTPS === "true";
const cli = fileURLToPath(new URL("../../../../bt-cli/build/index.js", import.meta.url));
const run = promisify(execFile);
const cwd = await mkdtemp(join(tmpdir(), "btc-document-result-"));
const file = join(cwd, "result.bs");
const xml = '<record><id TYPE="integer">9007199254740993</id><tag>alpha</tag><tag>beta</tag></record>';
const projected = { id: 9007199254740993n, tag: ["alpha", "beta"] };
const nested = { records: [projected] };
try {
  await writeFile(
    join(cwd, "btconfig.properties"),
    [`host=${host}`, `port=${port}`, `https=${overHttps}`, `username=${username}`, `password=${password}`].join("\n"),
    { mode: 0o600 },
  );
  for (const transport of ["soap", "kestrel"]) {
    const client = new WshcmClient({ host, port, overHttps, username, password, transport });
    await client.initialize();
    const evaluator = client.createEvaluator();
    const api = new WshcmApi(evaluator);
    try {
      for (const [expression, value] of [
        ["doc.TopElem", projected],
        ["doc", projected],
        ["{records:[doc.TopElem]}", nested],
        ["{records:[doc]}", nested],
      ]) {
        const code = `var doc = OpenDocFromStr(${JSON.stringify(xml)}); return ${expression};`;
        const expected = { ok: true, value };
        const actual = await api.execute({ code });
        assert.equal(actual.ok, true, transport + " SDK projection of " + expression);
        assert.deepEqual(actual, expected);
        await writeFile(file, code);
        const { stdout } = await run(process.execPath, [cli, "exec", file, "--transport", transport], { cwd, timeout: 30000 });
        const json = JSON.stringify(expected, (_, item) => (typeof item === "bigint" ? item.toString() : item));
        assert.deepEqual(JSON.parse(stdout), JSON.parse(json));
      }
      console.log(
        transport +
          ": SDK and CLI projected the document and its TopElem, directly and nested, with exact integer and repeated XML fields.",
      );
    } finally {
      assert.ok(await evaluator.close());
    }
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
