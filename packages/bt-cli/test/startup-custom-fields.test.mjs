import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { startupObjectLibrary } from "../build/core/startup-object-library.js";

const library = startupObjectLibrary(true);

test("OpenCodeLib startup variants contain only function declarations and one entry point", () => {
  for (const source of [startupObjectLibrary(), library]) {
    const tree = ts.createSourceFile("loader.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    assert.deepEqual(tree.parseDiagnostics, []);
    assert.ok(tree.statements.every(ts.isFunctionDeclaration));
    assert.equal(tree.statements.filter((fn) => fn.name?.text === "BtLoadStartupObjects").length, 1);
  }
});

// Exercise the release coordinator with an isolated document and a separately observable cache.
function fixture() {
  const state = {
    storage: "base",
    cache: "base",
    events: [],
    plans: ["subdivision", "request_type"].map((objectType, i) => ({
      scope: {
        objectType,
        ...(i && { templateId: "42" }),
        HasProperty(key) {
          return Object.hasOwn(this, key);
        },
      },
      operations: [{ op: "upsertField" }],
    })),
  };
  const context = {
    ArrayCount: (a) => a.length,
    UrlToFilePath: String,
    LoadFileDataRange: () => "[]",
    ParseJson: () => state.plans,
    StrLen: (s) => s.length,
    StrLeftCharRange: (s, n) => s.slice(0, n),
    alert: () => {},
    custom_templates: {
      Doc: { Url: "registry" },
      get Xml() {
        return state.cache;
      },
    },
    OpenDoc: () => ({ TopElem: { Name: "custom_templates", Xml: state.storage } }),
    ms_tools: {
      save_cached_doc(doc) {
        state.events.push("registry");
        state.storage = doc.TopElem.Xml;
        if (!state.staleReadback) state.cache = state.storage;
      },
    },
  };
  runInNewContext(library.replace(/for \((\w+) in (plans|req\.operations)\)/g, "for ($1 of $2)"), context);
  Object.assign(context, {
    BtStartupPrepareObjects: () => ({ plans: [{ exists: false }], results: [{ objectType: "request_type", id: "42" }] }),
    BtStartupFinishObjects: () => {
      state.events.push("objects");
      if (state.conflict) state.storage = "external";
      return [];
    },
    BtCfScope: (root) => root,
    BtCfSelect: (owner) => owner,
    BtCfDescribe: () => {},
    BtCfOwner(root, scope) {
      if (scope.templateId) assert.deepEqual(state.events, ["objects"]);
      return root;
    },
    BtCfApply(root, node, req) {
      if (state.invalid === req.scope.objectType) throw Error("InvalidPage");
      if (!state.noop) root.Xml += req.scope.objectType;
    },
  });
  return { state, load: () => context.BtLoadStartupObjects(["dir"]) };
}

test("one registry save after new owners, none on a repeat", () => {
  const { state, load } = fixture();
  load();
  assert.deepEqual(state.events, ["objects", "registry"]);
  assert.equal(state.storage, "basesubdivisionrequest_type");
  state.noop = true;
  state.events = [];
  load();
  assert.deepEqual(state.events, ["objects"]);
});

test("bad scopes, stale cache and unsupported operations stop before object saves", () => {
  for (const [prepare, diagnostic] of [
    [(s) => (s.invalid = "request_type"), /request_type\/42.*InvalidPage/],
    [(s) => (s.cache = "stale"), /CacheMismatch/],
    [(s) => (s.plans[1].operations[0].op = "removeTemplate"), /Unsupported/],
  ]) {
    const { state, load } = fixture();
    prepare(state);
    assert.throws(load, diagnostic);
    assert.deepEqual(state.events, []);
    assert.equal(state.storage, "base");
  }
});

test("the registry is rechecked after objects and read back after save", () => {
  const a = fixture();
  a.state.conflict = true;
  assert.throws(a.load, /not_attempted.*Conflict/);
  assert.deepEqual(a.state.events, ["objects"]);
  const b = fixture();
  b.state.staleReadback = true;
  assert.throws(b.load, /saved.*ReadbackMismatch/);
  assert.deepEqual(b.state.events, ["objects", "registry"]);
});
