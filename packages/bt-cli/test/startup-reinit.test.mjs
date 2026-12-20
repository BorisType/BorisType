import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { reinitModules } from "../build/core/pushing/reinit.js";
import { WshcmRequestError } from "@boristype/ws-client";

function dist(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "btc-reinit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "wt/bt-startup-objects"), { recursive: true });
  fs.mkdirSync(path.join(root, "source"));
  fs.writeFileSync(
    path.join(root, "source/api_ext.xml"),
    "<api_ext><apis><api><name>module:bt-startup-objects</name><libs><lib><path>x-local://wt/bt-startup-objects/init.xml</path></lib></libs></api></apis></api_ext>",
  );
  fs.writeFileSync(
    path.join(root, "wt/bt-startup-objects/init.xml"),
    '<SPXML-INLINE-FORM><OnInit PROPERTY="1" EXPR="applyObjects()"/></SPXML-INLINE-FORM>',
  );
  return root;
}

test("object-only push invokes the loader without the application runtime", async (t) => {
  const seen = [];
  await reinitModules(
    {
      eval: async (code) => {
        seen.push(code);
        return "ok";
      },
    },
    dist(t),
  );
  assert.equal(seen.length, 1);
  assert.match(seen[0], /applyObjects/);
});

test("push propagates startup or subsequent reset failure without reconnect/replay", async (t) => {
  const root = dist(t);
  fs.mkdirSync(path.join(root, "components/app"), { recursive: true });
  for (const failAt of [1, 2]) {
    const seen = [];
    const invoke = async (code) => {
      seen.push(code);
      if (seen.length === failAt) throw new WshcmRequestError("network", "request failed");
      return "ok";
    };
    await assert.rejects(
      reinitModules({ eval: invoke, evalCode: invoke }, root),
      (err) => !(err instanceof WshcmRequestError) && /request failed/.test(err.message),
    );
    assert.equal(seen.length, failAt);
    assert.match(seen[0], /applyObjects/);
  }
});

test("a native diagnostic reaches CI and an incomplete startup entry fails locally", async (t) => {
  const root = dist(t);
  await assert.rejects(
    reinitModules({ eval: async () => "error: ID 42 (validate, not_attempted): unknown field" }, root),
    /ID 42.*unknown field/,
  );
  fs.unlinkSync(path.join(root, "wt/bt-startup-objects/init.xml"));
  await assert.rejects(reinitModules({}, root), /startup.*init.xml/i);
});

function componentDist(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "btc-component-reinit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const startup = path.join(root, "components/sample-addon/bt-startup-objects");
  fs.mkdirSync(startup, { recursive: true });
  fs.writeFileSync(path.join(startup, "active.txt"), "a".repeat(64));
  return root;
}

function componentEvaluator(component, runtime, initialized = true) {
  const context = {
    GetSharedDoc: (name) => (name === "sample-addon" ? component : undefined),
    tools_component: { is_init: (name) => name === "sample-addon" && initialized },
    StrLeftCharRange: (s, n) => s.slice(0, n),
    ...(runtime && { bt: runtime }),
  };
  // Model the remote evaluator's result boundary, including transport faults.
  const execute = async (code) => {
    try {
      return runInNewContext(`(function () { ${code} })()`, context);
    } catch {
      throw Error("transport fault");
    }
  };
  return { eval: execute, evalCode: execute };
}

test("push calls a hyphenated component once and resets an installed runtime before init", async (t) => {
  const root = componentDist(t);
  for (const runtimeInstalled of [false, true]) {
    const calls = [];
    const runtime = runtimeInstalled ? { init_require: () => calls.push("reset") } : undefined;
    const component = { BtInitWithStartupObjects: () => calls.push("init") };
    await reinitModules(componentEvaluator(component, runtime), root);
    assert.deepEqual(calls, runtimeInstalled ? ["reset", "init"] : ["init"]);
  }
});

test("component push reports the object diagnostic and dispatches init once", async (t) => {
  let inits = 0;
  const component = {
    BtInitWithStartupObjects() {
      inits++;
      throw "cost_center/42.xml (validate, not_attempted): unknown field";
    },
  };
  const runtime = { init_require() {} };
  await assert.rejects(
    reinitModules(componentEvaluator(component, runtime), componentDist(t)),
    /sample.*cost_center\/42.xml.*unknown field/,
  );
  assert.equal(inits, 1);
});

test("component push reports an inactive component without invoking its initializer", async (t) => {
  let inits = 0;
  const runtime = { init_require() {} };
  const evaluator = componentEvaluator({ BtInitWithStartupObjects: () => inits++ }, runtime, false);
  await assert.rejects(reinitModules(evaluator, componentDist(t)), /sample.*(active|initialized)/i);
  assert.equal(inits, 0);
});

test("a cached component from before the first object release fails before application init", async (t) => {
  let inits = 0;
  const component = {
    init: () => inits++,
    BtInitWithStartupObjects() {
      throw "Unknown method: BtInitWithStartupObjects()\n(BtInitWithStartupObjects(), Unknown source, line 1)";
    },
  };
  const evaluator = componentEvaluator(component, { init_require() {} });
  await assert.rejects(reinitModules(evaluator, componentDist(t)), /sample.*restart HCM.*Unknown method: BtInitWithStartupObjects/is);
  assert.equal(inits, 0);
});
