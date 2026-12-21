// Compare both public SDK transports against the same disposable HCM node.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WshcmApi, WshcmClient } from "../../../../ws-client/build/index.js";
import { directTestProxy } from "./direct-test-proxy.mjs";

const { WSHCM_HOST: host, WSHCM_USERNAME: username, WSHCM_PASSWORD: password } = process.env;
assert.ok(host && username && password, "Set the connection to a disposable stand");
const node = { host, port: Number(process.env.WSHCM_PORT ?? 80), overHttps: process.env.WSHCM_HTTPS === "true" };
const credentials = { username, password };
const proxy = await directTestProxy(node, ["packages"]);
const control = new WshcmClient({ ...node, ...credentials, transportInstall: "manual" });
const direct = new WshcmClient({ host: "127.0.0.1", port: proxy.port, overHttps: false, transport: "kestrel", ...credentials });
const evaluator = control.createEvaluator();
const projectDirectory = await mkdtemp(join(tmpdir(), "btc-package-schema-parity-"));
const local = {
  projectDirectory,
  sharedDirectory: join(projectDirectory, "shared"),
  artifactDirectory: join(projectDirectory, "artifacts"),
};
const setup = new WshcmApi(evaluator, local);
const packages = { control: setup.packages, kestrel: new WshcmApi(direct.createEvaluator(), local).packages };
const marker = "btc-schema-" + randomUUID();
let member;

async function scenario(writer, reader) {
  const schemaId = randomUUID();
  const outcomes = [];
  const list = { offset: 0, limit: 1000 };
  const before = await writer.listSchemas(list);
  assert.deepEqual(before, await reader.listSchemas(list));
  async function mutate(method, input) {
    const operationId = input.operationId ?? randomUUID();
    const result = await writer[method]({ ...input, operationId });
    assert.equal(result.schemaId, schemaId);
    assert.deepEqual(result.errors, []);
    assert.equal(result.operation.operationId, operationId);
    assert.equal(result.operation.status, "completed");
    assert.deepEqual(await reader.getOperation({ operationId }), result.operation);
    assert.deepEqual(await writer.getOperation({ operationId }), result.operation);
    const { operationId: _, ...receipt } = result.operation;
    outcomes.push(receipt);
    return result;
  }
  async function read() {
    const result = await writer.getSchema({ schemaId });
    assert.deepEqual(result, await reader.getSchema({ schemaId }));
    return result;
  }
  let finished = false;
  try {
    await mutate("saveSchema", { name: marker, operationId: schemaId });
    const empty = await read();
    const listed = await writer.listSchemas(list);
    assert.deepEqual(listed, await reader.listSchemas(list));
    assert.equal(listed.total, before.total + 1);
    assert.ok(listed.items.some((s) => s.schemaId === schemaId && s.name === marker));
    await mutate("addObjects", { schemaId, revision: empty.revision, objectIds: [member] });
    const added = await read();
    assert.deepEqual(
      added.objects.map((o) => o.id),
      [member],
    );
    for (const operation of ["saveSchema", "exportPackage"]) {
      const operationId = randomUUID();
      const outputPath = operationId + ".zip";
      const input = { schemaId, revision: empty.revision, operationId };
      await assert.rejects(
        writer[operation](operation === "saveSchema" ? { ...input, name: "stale" } : { ...input, outputPath }),
        (error) => {
          const { code, phase, status } = error.details;
          assert.equal(code, "Conflict");
          assert.equal(status, "not_attempted");
          outcomes.push({ code, phase, status });
          return true;
        },
      );
      const failure = await reader.getOperation({ operationId });
      assert.equal(failure.status, "failed");
      assert.deepEqual(failure, await writer.getOperation({ operationId }));
      // Separate executions carry their own Datex source locations after the diagnostic.
      const [message] = failure.error.split(/\r?\n/);
      assert.equal(message, "Common schema document changed; read again");
      outcomes.push({ operation: failure.operation, phase: failure.phase, message });
      assert.ok(!(await readdir(projectDirectory)).includes(outputPath));
    }
    assert.deepEqual(await read(), added);
    await mutate("saveSchema", {
      schemaId,
      revision: added.revision,
      name: marker + "-updated",
      settings: { processCustomTemplates: true, customTemplates: ["subdivision"] },
      editable: [{ id: member, editable: true }],
    });
    const updated = await read();
    assert.equal(updated.name, marker + "-updated");
    assert.deepEqual(updated.settings.customTemplates, ["subdivision"]);
    assert.equal(updated.settings.processCustomTemplates, true);
    assert.equal(updated.objects[0].editable, true);
    await mutate("removeObjects", { schemaId, revision: updated.revision, objectIds: [member] });
    const removed = await read();
    assert.deepEqual(removed.objects, []);
    await mutate("deleteSchema", { schemaId, revision: removed.revision });
    assert.deepEqual(await writer.listSchemas(list), before);
    assert.deepEqual(await reader.listSchemas(list), before);
    finished = true;
    return outcomes;
  } finally {
    if (!finished) {
      const current = (await setup.packages.listSchemas(list)).items.find((item) => item.schemaId === schemaId);
      if (current) {
        assert.ok([marker, marker + "-updated"].includes(current.name));
        await setup.packages.deleteSchema({ schemaId, revision: current.revision });
      }
    }
  }
}

try {
  await control.initialize();
  await direct.initialize();
  member = (
    await setup.objects.save({
      mode: "create",
      formUrl: "x-local://wtv/wtv_cost_center.xmd",
      xml: `<cost_center><code>${marker}</code><name>${marker}</name></cost_center>`,
    })
  ).id;
  const fromControl = await scenario(packages.control, packages.kestrel);
  const fromKestrel = await scenario(packages.kestrel, packages.control);
  assert.deepEqual(fromKestrel, fromControl);
  console.log(JSON.stringify({ directRequests: proxy.verify(), successfulMutationsPerSession: 5, staleRevisionsRejected: 4 }));
} finally {
  try {
    if (member) {
      const object = await setup.objects.get({ id: member });
      assert.ok(object.xml.includes("<code>" + marker + "</code>"));
      await setup.objects.delete({ id: member, readToken: object.readToken });
    }
  } finally {
    try {
      const closed = await evaluator.close();
      if (member) assert.ok(closed, "Failed to close fixture evaluator");
    } finally {
      await rm(projectDirectory, { recursive: true, force: true });
      await proxy.close();
    }
  }
}
