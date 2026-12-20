import { readFileSync } from "node:fs";
const library = readFileSync(new URL("../resources/kestrel/release/spxml/objects.bs", import.meta.url), "utf8");
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { WshcmApi, WshcmObjectError } from "../build/index.js";

const id = "9007199254741001";
const newId = "9007199254741003";
const code = "copy.en_1-A";
const name = "  Новый 'тип' 🌍  ";

function platform({ canRead = true, type = "web_mode", sourceId = id, occupied, queryFails, helperFails, saveFails } = {}) {
  const user = { Name: "collaborator", id: { Value: 7n } };
  const source = { Name: type, code: { Value: "source" }, name: { Value: name } };
  const calls = [];
  const manager = {};
  const copy = {
    DocID: BigInt(newId),
    TopElem: {
      func_managers: {
        ObtainChildByKey(actor) {
          assert.equal(actor, user.id.Value);
          return manager;
        },
      },
    },
    Save() {
      calls.push("save");
      assert.equal(copy.TopElem.changed, true);
      if (saveFails) throw Error("postprocessing save failed");
    },
  };
  const globals = {
    LdsCurUserID: user.id.Value,
    EncodeJson: JSON.stringify,
    ParseJson(s) {
      return {
        ...JSON.parse(s),
        GetOptProperty(key, fallback) {
          return this[key] ?? fallback;
        },
      };
    },
    Int: BigInt,
    StrInt: String,
    StrCharCount: (s) => s.length,
    UrlFromDocID: String,
    OpenDoc(key) {
      if (key === String(user.id.Value)) return { TopElem: user, DocID: user.id.Value };
      assert.equal(key, id);
      return { DocID: BigInt(sourceId), TopElem: source };
    },
    XQueryLiteral: (s) => "'" + s + "'",
    XQuery(query) {
      if (queryFails) throw new Error("catalog unavailable");
      const match =
        /^for \$elem in (web_modes|override_web_templates) where \$elem\/(code|mode) = 'copy\.en_1-A' return \$elem\/Fields\('id'\)$/.exec(
          query,
        );
      assert.ok(match, query);
      assert.equal(match[2], match[1] === "web_modes" ? "code" : "mode");
      return match[1] === occupied ? [{ id: 1n }] : [];
    },
    ArrayOptFirstElem: (arr) => arr[0],
    tools: {
      get_cur_user_id: () => user.id.Value,
      common_filling(kind, node, actor, employee) {
        assert.equal(kind, "collaborator");
        assert.equal(node, manager);
        assert.equal(actor, user.id.Value);
        assert.equal(employee, user);
        calls.push("manager");
      },
    },
    tools_web: {
      check_access(elem, actor, employee) {
        assert.equal(elem, source);
        assert.equal(actor, user.id.Value);
        assert.equal(employee, user);
        calls.push("source access");
        return canRead;
      },
    },
    tools_lp: {
      copy_web_mode(elem, fields) {
        assert.equal(elem, source);
        calls.push({ ...fields });
        if (helperFails) throw Error("native helper failed after writing a child");
        return copy;
      },
    },
  };
  const api = new WshcmApi({
    directPlatformCall: async (route, input) => {
      assert.equal(route, "objects/mutate");
      assert.equal(input.mode, "copy_page_type");
      return runInNewContext(library + '\nBtCopyHttpPageType(input.id,input.code,input.name ?? "")', { ...globals, input });
    },
  });
  return { api, calls };
}

test("page copy checks the source and copies it without requiring access to the LPE editor", async () => {
  for (const args of [
    { id, code },
    { id, code, name: "Копия 🌍" },
  ]) {
    const { api, calls } = platform();
    assert.deepEqual(await api.pageTypes.copy(args), { id: newId });
    assert.deepEqual(calls.slice(-3), [{ code, name: args.name ?? name }, "manager", "save"]);
    assert.ok(calls.includes("source access"));
  }
});

test("page copy rejects denied access, invalid source and occupied codes before calling the native helper", async () => {
  for (const [cfg, destCode, errorCode] of [
    [{ canRead: false }, code, "AccessDenied"],
    [{ type: "resource" }, code, "InvalidSource"],
    [{ queryFails: true }, code, "PlatformError"],
    [{ sourceId: newId }, code, "InvalidSource"],
    [{}, "source", "Conflict"],
    [{ occupied: "web_modes" }, code, "Conflict"],
    [{ occupied: "override_web_templates" }, code, "Conflict"],
  ]) {
    const { api, calls } = platform(cfg);
    await assert.rejects(api.pageTypes.copy({ id, code: destCode }), (err) => {
      assert.ok(err instanceof WshcmObjectError);
      assert.equal(err.details.error.code, errorCode);
      assert.equal(err.details.id, undefined);
      assert.equal(err.details.writeStatus, "not_attempted");
      return true;
    });
    assert.ok(calls.every((op) => typeof op === "string" && op !== "save"));
  }
});

test("page copy reports partial writes after entering the helper and retains the candidate ID once known", async () => {
  for (const [cfg, candidateId] of [
    [{ helperFails: true }, undefined],
    [{ saveFails: true }, newId],
  ]) {
    const { api, calls } = platform(cfg);
    await assert.rejects(api.pageTypes.copy({ id, code }), (err) => {
      assert.equal(err.details.writeStatus, "unknown");
      assert.equal(err.details.id, candidateId);
      return true;
    });
    assert.equal(calls.filter((op) => typeof op === "object").length, 1);
  }
});

test("direct page copy uses one mutation and strict typed inputs", async () => {
  const calls = [];
  const api = new WshcmApi({
    eval: () => assert.fail("Unexpected fallback"),
    async directPlatformCall(route, payload) {
      calls.push({ route, payload });
      return JSON.stringify({ ok: true, id: newId, writeStatus: "saved" });
    },
  });
  for (const options of [{}, { name }, { name: " " }]) {
    assert.deepEqual(await api.pageTypes.copy({ id, code, ...options }), { id: newId });
    assert.deepEqual(calls.at(-1), { route: "objects/mutate", payload: { mode: "copy_page_type", id, code, ...options } });
  }
  for (const options of [
    { id: 23 },
    { code: "" },
    { code: "copy\n" },
    { code: "a/b" },
    { code: "Тест" },
    { name: "" },
    { name: "a\0b" },
    { name: "\ud800" },
    { readToken: "ignored" },
  ])
    await assert.rejects(api.pageTypes.copy({ id, code, ...options }));
  assert.equal(calls.length, 3);
});
