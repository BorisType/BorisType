import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { WshcmApi, WshcmObjectDeleteError, WshcmObjectError } from "../build/index.js";

const id = "18446744073709551615";
const formUrl = "x-local://wtv/probe.xmd";
const xml = "<probe><name>Я👋</name></probe>";
const revision = "e2f9a32951be2ba232742e676c6d132d065cd02160c6ec564d6f404498052753";
const document = { id, formUrl, root: "probe", xml };
const read = { ok: true, ...document, schemaXml: "<form/>" };

function result({ mode, dryRun }) {
  if (mode === "trash") return { ok: true, id, mode, deleteStatus: "deleted" };
  if (mode === "patch") return { ok: true, ...document, changed: true, dryRun, writeStatus: dryRun ? "not_attempted" : "saved" };
  return { ok: true, ...document, writeStatus: "saved" };
}

test("by-ID reads return the revision and direct mutations use one compact request without a grant", async () => {
  const calls = [];
  const api = new WshcmApi({
    eval: () => assert.fail("unexpected SOAP call"),
    async directObjectRead(operation, request) {
      calls.push([operation, request]);
      return JSON.stringify(read);
    },
    async directPlatformCall(route, request) {
      calls.push([route, request]);
      return JSON.stringify(result(request));
    },
  });
  assert.deepEqual(await api.objects.getById({ id }), { ...document, revision });
  assert.equal((await api.objects.patchById({ id, xml, dryRun: true, ifMatch: revision.toUpperCase() })).writeStatus, "not_attempted");
  assert.equal((await api.objects.patchById({ id, xml })).writeStatus, "saved");
  assert.equal((await api.objects.replaceById({ id, xml, ifMatch: revision })).writeStatus, "saved");
  assert.equal((await api.objects.trashById({ id })).deleteStatus, "deleted");
  assert.deepEqual(calls, [
    ["get_object", { operation: "get_object", id }],
    ["objects/mutate", { byId: true, mode: "patch", id, xml, dryRun: true, ifMatch: revision }],
    ["objects/mutate", { byId: true, mode: "patch", id, xml, dryRun: false }],
    ["objects/mutate", { byId: true, mode: "replace", id, xml, ifMatch: revision }],
    ["objects/mutate", { byId: true, mode: "trash", id }],
  ]);
});

test("SOAP by-ID mutations send the inspected tree, the optional declared form, and a revision in the same call", async () => {
  const calls = [];
  const api = new WshcmApi({
    async eval(script) {
      const stop = {};
      let request;
      assert.throws(
        () =>
          runInNewContext("(function(){" + script + "})()", {
            EncodeJson: JSON.stringify,
            ParseJson(json) {
              request = JSON.parse(json);
              throw stop;
            },
          }),
        (error) => error === stop,
      );
      calls.push(request);
      return JSON.stringify(JSON.stringify(result({ mode: "trash", ...request })));
    },
  });
  const full = `<probe SPXML-FORM="${formUrl}"><id>${id}</id><doc_info/></probe>`;
  await api.objects.replaceById({ id, xml: full, ifMatch: revision });
  await api.objects.patchById({ id, xml });
  await api.objects.trashById({ id, ifMatch: revision });
  const [{ nodes: replaceNodes, ...replace }, { nodes: patchNodes, ...patch }, trash] = calls;
  assert.deepEqual(replace, {
    operation: "save_object",
    mode: "replace",
    byId: true,
    id,
    xml: full,
    root: "probe",
    formUrl,
    hasAudit: true,
    ifMatch: revision,
  });
  assert.deepEqual(
    replaceNodes.map((n) => n.path),
    [[], ["id"], ["doc_info"]],
  );
  assert.deepEqual(patch, { operation: "patch_object", mode: "patch", byId: true, id, xml, root: "probe", dryRun: false });
  assert.deepEqual(
    patchNodes.map((n) => [n.path, n.mode]),
    [
      [[], "auto"],
      [["name"], "auto"],
    ],
  );
  assert.deepEqual(trash, { id, byId: true, ifMatch: revision });
});

test("by-ID operations reject token, snapshot and unsupported XML inputs before dispatch", async () => {
  let calls = 0;
  const api = new WshcmApi({
    eval: async () => {
      calls++;
      return "";
    },
  });
  for (const [method, fields] of [
    ["getById", { readToken: "extra" }],
    ["patchById", { xml, expected: {} }],
    ["replaceById", { xml, formUrl }],
    ["replaceById", { xml: "<probe><id>1</id></probe>" }],
    ["replaceById", { xml: '<probe SPXML-FORM="other"/>' }],
    ["patchById", { xml: '<probe><name bt-mode="wrong"/></probe>' }],
    ["trashById", { ifMatch: "123" }],
    ["trashById", { readToken: "extra" }],
  ])
    await assert.rejects(api.objects[method]({ id, ...fields }));
  assert.equal(calls, 0);
});

test("by-ID calls preserve native conflict status and reject mismatched response identities", async () => {
  let response;
  let calls = 0;
  const api = new WshcmApi({
    async directPlatformCall() {
      calls++;
      return JSON.stringify(response);
    },
  });
  for (const [method, args, status, kind] of [
    ["patchById", { xml }, "writeStatus", WshcmObjectError],
    ["replaceById", { xml }, "writeStatus", WshcmObjectError],
    ["trashById", {}, "deleteStatus", WshcmObjectDeleteError],
  ]) {
    const details = {
      ok: false,
      id,
      phase: "validate",
      [status]: "not_attempted",
      error: { code: "Conflict", message: "Revision mismatch" },
    };
    response = details;
    await assert.rejects(api.objects[method]({ id, ...args, ifMatch: revision }), (e) => {
      assert.ok(e instanceof kind);
      assert.deepEqual(e.details, details);
      return true;
    });
    response = { ...details, id: "1" };
    await assert.rejects(api.objects[method]({ id, ...args }), (e) => e.details.id === id && e.details[status] === "unknown");
  }
  assert.equal(calls, 6);
});

test("by-ID mutations invalidate an existing grant for the same object", async () => {
  const api = new WshcmApi({
    async directObjectRead() {
      return JSON.stringify(read);
    },
    async directPlatformCall(route, request) {
      return JSON.stringify(result(request));
    },
  });
  const { readToken } = await api.objects.get({ id });
  await api.objects.replaceById({ id, xml });
  await assert.rejects(api.objects.delete({ id, readToken }), /ReadRequired/);
});

test("by-ID patch rejects an audit-field mutation before dispatch", async () => {
  let calls = 0;
  const api = new WshcmApi({
    async directPlatformCall() {
      calls++;
      return "";
    },
  });
  await assert.rejects(
    api.objects.patchById({ id, xml: "<probe><doc_info/></probe>" }),
    (error) =>
      error instanceof WshcmObjectError &&
      error.details.phase === "input" &&
      error.details.writeStatus === "not_attempted" &&
      /doc_info/.test(error.message),
  );
  assert.equal(calls, 0);
});

test("stateless reads and previews retain an existing grant", async () => {
  const api = new WshcmApi({
    async directObjectRead() {
      return JSON.stringify(read);
    },
    async directPlatformCall(route, request) {
      return JSON.stringify(result(request));
    },
  });
  const { readToken } = await api.objects.get({ id });
  await api.objects.getById({ id });
  await api.objects.patchById({ id, xml, dryRun: true });
  assert.equal((await api.objects.delete({ id, readToken })).deleteStatus, "deleted");
});
