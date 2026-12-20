import { readFileSync } from "node:fs";
const library = readFileSync(new URL("../resources/kestrel/release/spxml/objects.bs", import.meta.url), "utf8");
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { UnauthorizedError, WshcmApi, WshcmDispatchError, WshcmObjectError } from "../build/index.js";

const sourceId = "9007199254740993";
const copyId = "9007199254740995";

function platform({ fields, allowed = true, boundId = copyId, saveError } = {}) {
  const form = "x-local://wtv/wtv_probe.xmd";
  const record = { id: sourceId, name: "Курс", code: "demo", lastname: "Иванов", rows: [{ link: sourceId }], ...fields };
  const saved = new Map([[sourceId, structuredClone(record)]]);
  const calls = [];
  const globals = {
    ParseJson: JSON.parse,
    EncodeJson: JSON.stringify,
    DefaultDb: "data",
    Int: BigInt,
    StrInt: String,
    StrCharCount: (s) => s.length,
    ms_tools: { check_cur_user_access_blocks: (block) => block === "admin" && allowed },
    tools: {
      get_object_form_url(name, catalog) {
        assert.equal(name, "probe");
        assert.equal(catalog, false);
        return form;
      },
    },
    UrlFromDocID: String,
    OpenDoc(id) {
      calls.push(["open", id]);
      const data = saved.get(id);
      if (!data) throw new Error("Missing document");
      return { DocID: BigInt(data.id), TopElem: { Name: "probe", ...structuredClone(data) } };
    },
    OpenNewDoc(url) {
      assert.equal(url, form);
      const top = {
        Name: "probe",
        AssignElem(elem) {
          Object.assign(this, structuredClone(elem));
        },
        ChildExists(key) {
          return Object.hasOwn(this, key);
        },
      };
      return {
        TopElem: top,
        BindToDb(...args) {
          assert.deepEqual(args, ["data"]);
          this.DocID = BigInt(boundId);
          top.id = boundId;
        },
        Save() {
          calls.push(["save", top.id]);
          if (saveError) throw new Error(saveError);
          saved.set(top.id, Object.fromEntries(Object.keys(record).map((key) => [key, structuredClone(top[key])])));
        },
      };
    },
  };
  const api = new WshcmApi({
    directPlatformCall: async (route, input) => {
      assert.equal(route, "objects/mutate");
      assert.equal(input.mode, "copy");
      return runInNewContext(library + "\nBtCopyHttpObject(input.id)", { ...globals, input });
    },
  });
  return { api, record, saved, calls };
}

test("copy preserves fields and references, clears is_std when present and binds a fresh exact ID", async () => {
  for (const fields of [{ is_std: true }, {}]) {
    const { api, saved, record, calls } = platform({ fields });
    assert.deepEqual(await api.objects.copy({ id: sourceId }), { id: copyId });
    assert.deepEqual(saved.get(sourceId), record);
    assert.deepEqual(saved.get(copyId), { ...record, ...("is_std" in fields && { is_std: false }), id: copyId });
    assert.equal(calls.filter(([operation]) => operation === "save").length, 1);
  }
});

test("copy does not save on denied access, a missing object, or a binding that reuses source identity", async () => {
  for (const [options, id, phase] of [
    [{ allowed: false }, sourceId, "validate"],
    [{}, "17", "read"],
    [{ boundId: sourceId }, sourceId, "bind"],
  ]) {
    const { api, saved, calls } = platform(options);
    await assert.rejects(api.objects.copy({ id }), (error) => {
      assert.ok(error instanceof WshcmObjectError);
      assert.equal(error.details.phase, phase);
      assert.equal(error.details.writeStatus, "not_attempted");
      assert.equal(error.details.id, undefined);
      return true;
    });
    assert.equal(saved.size, 1);
    assert.ok(calls.every(([op]) => op !== "save"));
  }
});

test("copy preserves candidate identity on native save error without retry", async () => {
  const { api, calls } = platform({ saveError: "Save outcome uncertain" });
  await assert.rejects(api.objects.copy({ id: sourceId }), (error) => {
    assert.equal(error.details.id, copyId);
    assert.equal(error.details.phase, "save");
    assert.equal(error.details.writeStatus, "unknown");
    return true;
  });
  assert.equal(calls.filter(([op]) => op === "save").length, 1);
});

test("authentication rejection reports that no copy was attempted", async () => {
  const api = new WshcmApi({
    directPlatformCall: async () => {
      throw new UnauthorizedError("Unauthorized", 401);
    },
  });
  await assert.rejects(api.objects.copy({ id: sourceId }), (error) => {
    assert.ok(error instanceof WshcmObjectError);
    assert.equal(error.details.writeStatus, "not_attempted");
    assert.equal(error.details.id, undefined);
    return true;
  });
});

test("direct copy uses one mutation and reports a lost or inconsistent response as unknown", async () => {
  let calls = 0;
  let reply = { ok: true, id: copyId, writeStatus: "saved" };
  const api = new WshcmApi({
    eval: () => assert.fail("Unexpected fallback"),
    async directPlatformCall(route, request) {
      calls++;
      assert.equal(route, "objects/mutate");
      assert.deepEqual(request, { mode: "copy", id: sourceId });
      if (reply instanceof Error) throw reply;
      return JSON.stringify(reply);
    },
  });
  assert.deepEqual(await api.objects.copy({ id: sourceId }), { id: copyId });
  for (const [value, outcome] of [
    [{ ok: true, id: sourceId, writeStatus: "saved" }, "unknown"],
    [{ ok: true, id: "0", writeStatus: "saved" }, "unknown"],
    [new Error("connection lost"), "unknown"],
    [new WshcmDispatchError("connection unavailable", false), "not_attempted"],
  ]) {
    reply = value;
    await assert.rejects(api.objects.copy({ id: sourceId }), (error) => {
      assert.ok(error instanceof WshcmObjectError);
      assert.equal(error.details.writeStatus, outcome);
      assert.equal(error.details.id, undefined);
      return true;
    });
  }
  await assert.rejects(api.objects.copy({ id: 7 }));
  await assert.rejects(api.objects.copy({ id: sourceId, readToken: "unused" }));
  assert.equal(calls, 5);
});
