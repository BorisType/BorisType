import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { WshcmClient } from "@boristype/ws-client";
import { localStand } from "./stand.mjs";

const hash = (text) => createHash("sha256").update(text).digest("hex");

test("system information through CLI/stdio/Kestrel on the existing local stand", { timeout: 120000 }, async (t) => {
  const stand = localStand();
  const baseline = new Set(stand.evaluators());
  const { client, transport } = stand.createClient();
  t.after(async () => {
    try {
      await client.close();
    } finally {
      assert.deepEqual(new Set(stand.evaluators()), baseline);
    }
  });

  const sdk = new WshcmClient({
    transportInstall: "manual",
    host: stand.host,
    port: 80,
    overHttps: false,
    username: process.env.WSHCM_E2E_USERNAME,
    password: process.env.WSHCM_E2E_PASSWORD,
    requestTimeout: 15000,
  });
  const ev = sdk.createEvaluator();
  const version = await ev.eval("return tools.get_version('wtv',false);");
  const nativeReport = await ev.eval("return tools_report.gather_system_info();");
  assert.equal(typeof nativeReport, "string");
  await client.connect(transport, { timeout: 35000 });

  async function collect(args) {
    const response = await client.callTool({ name: "wshcm_get_system_info", arguments: args }, { timeout: 35000 });
    // Do not print report contents or arbitrary server diagnostics on failure.
    assert.notEqual(response.isError, true, "System information tool returned an error");
    return JSON.parse(response.content[0].text);
  }
  const overview = await collect({});
  assert.deepEqual(Object.keys(overview), ["summary"]);
  assert.equal(overview.summary.hcmVersion, version);
  const full = await collect({ includeReport: true });
  assert.deepEqual(full.summary, overview.summary);
  assert.equal(typeof full.report, "string");
  assert.ok(Buffer.byteLength(full.report) <= 256 * 1024);
  // Compare exact bytes without exposing configuration in assertion messages.
  assert.equal(hash(full.report), hash(nativeReport));
  for (const section of ["xHTTP.ini", "spxml_unibridge_config.xml", "Global Settings"]) {
    assert.ok(full.report.includes(section), `Expected native section ${section}`);
  }

  // Exercise the same native EncodeJson string carrier independently of report
  // formatting, including CRLF/CR, tabs and Unicode.
  const probe = "CRLF\r\nCR\rLF\n\t Я中👋";
  const carrier = await ev.eval("return EncodeJson(" + JSON.stringify(probe) + ");");
  assert.equal(JSON.parse(carrier), probe);
  t.diagnostic(
    JSON.stringify({
      image: stand.image,
      imageId: stand.imageId,
      carrier: "CLI/stdio/Kestrel/EncodeJson",
      summary: full.summary,
      reportBytes: Buffer.byteLength(full.report),
      reportSha256: hash(full.report),
      crlfCount: (full.report.match(/\r\n/g) ?? []).length,
    }),
  );
});
