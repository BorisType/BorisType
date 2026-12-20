// Only on an isolated HCM with cost_center and the matching Kestrel generation.
import { WshcmClient } from "../../build/index.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password);
const client = new WshcmClient({ host, username, password, port: 80, overHttps: false, transportInstall: "manual" });
const e = client.createEvaluator();
const evaluate = async (code) => JSON.parse(await e.eval(code));
const code = "bt_git_" + crypto.randomUUID().replaceAll("-", "");
const cli = fileURLToPath(new URL("../../../bt-cli/build/index.js", import.meta.url));
const parent = await mkdtemp(join(tmpdir(), "bt-git-"));
try {
  await client.initialize();
  await e.initialize();
  const id = await evaluate(
    `var d=OpenNewDoc("x-local://wtv/wtv_cost_center.xmd");d.BindToDb(DefaultDb);var a=d.TopElem;a.name=a.code="${code}";a.parent_id=Int("9007199254740993");a.subdivisions.AddChild().subdivision_id=Int("9007199254740994");a.subdivisions.AddChild().subdivision_id=Int("9007199254740995");d.Save();return EncodeJson(StrInt(d.DocID));`,
  );
  {
    const transport = "kestrel";
    const cwd = await mkdtemp(join(parent, "node-"));
    await writeFile(
      join(cwd, "btconfig.properties"),
      "host=" + host + "\nport=80\nusername=" + username + "\npassword=" + password + "\nhttps=false\n",
      { mode: 0o600 },
    );
    const run = async (...args) =>
      JSON.parse((await promisify(execFile)(process.execPath, [cli, "objects", ...args, "--transport", transport], { cwd })).stdout);
    const result = await run("pull", id, "--json");
    const path = join(cwd, "objects", "cost_center", id + ".xml");
    assert.equal(result.file.path, path);
    const xml = await readFile(path, "utf8");
    assert.ok(!xml.includes("<doc_info>"));
    assert.ok(xml.includes(code));
    const dry = await run("apply", path, "--dry-run");
    assert.equal(dry.status, "unchanged");
    const diff = () => run("diff", id, "--file", path, "--json");
    assert.equal((await diff()).equal, true);
    const edited = "Локальная правка " + transport;
    await writeFile(path, xml.replace(/<name>[^<]*<\/name>/, "<name>" + edited + "</name>"));
    await assert.rejects(run("pull", id, "--json"));
    assert.match(await readFile(path, "utf8"), /Локальная правка/);
    const change = await diff();
    assert.deepEqual(
      change.changes.map((c) => c.path),
      ["name"],
    );
    assert.equal(change.changes[0].after, edited);
    assert.equal((await diff()).revision, change.revision);
    assert.equal((await run("apply", path)).status, "updated");
    assert.equal((await diff()).equal, true);
    console.log(transport, result.root, id, dry.status, "diff/apply/diff");
    if (process.env.WSHCM_SECONDARY) {
      const node = await mkdtemp(join(parent, "compare-"));
      await writeFile(
        join(node, "btconfig.properties"),
        "host=" + process.env.WSHCM_SECONDARY + "\nport=80\nusername=" + username + "\npassword=" + password + "\nhttps=false\n",
        { mode: 0o600 },
      );
      const comparison = await run("diff", "6873392342463553796", "--against", node, "--json");
      assert.ok(comparison.otherRevision);
      console.log("Cross-node web_mode", comparison.count, comparison.formsDiffer);
    }
  }
} finally {
  try {
    const cleanup = await evaluate(
      `var rows=ArraySelectAll(XQuery("for $c in cost_centers where $c/code='${code}' return $c/Fields('id')"));if(ArrayCount(rows)==1){var d=OpenDoc(UrlFromDocID(rows[0].id));if(d.TopElem.Name=='cost_center'&&d.TopElem.code=='${code}')DeleteDoc(d.Url,true);}return EncodeJson(ArrayCount(XQuery("for $c in cost_centers where $c/code='${code}' return $c/Fields('id')")));`,
    );
    assert.equal(cleanup, 0);
  } finally {
    await e.close();
    await rm(parent, { recursive: true, force: true });
  }
}
