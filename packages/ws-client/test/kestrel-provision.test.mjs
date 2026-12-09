import assert from "node:assert/strict";
import test from "node:test";
import { provisionKestrelComponent } from "../build/hcm/runtime/kestrel.js";

test("denied provisioning closes the evaluator and sends no installer bytes", async () => {
  const calls = [];
  const evaluator = {
    async initialize() {
      calls.push("setup");
    },
    async eval(script) {
      assert.match(script, /get_cur_user/);
      assert.doesNotMatch(script, /[A-Za-z0-9+/]{200}/);
      calls.push("admission");
      return false;
    },
    async close() {
      calls.push("close");
      return true;
    },
  };
  const soap = {
    async initialize() {
      calls.push("login");
    },
    createEvaluator() {
      return evaluator;
    },
  };
  await assert.rejects(() => provisionKestrelComponent(soap), /admin/i);
  assert.deepEqual(calls, ["login", "setup", "admission", "close"]);
});

test("fixed startup bundle stages once via an admin session, including when the response is lost", async () => {
  const { runInNewContext } = await import("node:vm");
  const { posix } = await import("node:path");
  const { runtimeTransport } = await import("./helpers/runtime-transport.mjs");
  const { getBundledKestrelIdentity } = await import("../build/hcm/runtime/kestrel.js");
  const { version, buildId } = await getBundledKestrelIdentity();
  for (const loseResponse of [false, true]) {
    const runtime = runtimeTransport();
    let stages = 0,
      closed = 0;
    const evaluator = {
      async initialize() {},
      async eval(source) {
        assert.match(source, /btInstallUser.access.is_arm_admin/);
        if (source.endsWith("return true;")) return true;
        if (source.includes("// BorisType runtime bootstrap"))
          return runtime.eval(source.slice(source.indexOf("// BorisType runtime bootstrap")));
        return runInNewContext("(function() {" + source.slice(source.indexOf("// Resolve the verified package helper")) + "})()", {
          FilePath: posix.join,
          AppDirectoryPath: () => "/hcm",
          EncodeJson: JSON.stringify,
          tools: {
            dotnet_host: {
              Object: {
                GetAssembly: (path) => {
                  assert.match(path, /\/bootstrap\/BorisType.RuntimeBootstrap.B/);
                  return {
                    CallClassStaticMethod(type, method, args) {
                      stages++;
                      assert.equal(type, "BorisType.RuntimeBootstrap.KestrelInstaller");
                      assert.equal(method, "Stage");
                      const [root, manifest, payload] = args;
                      assert.equal(root, "/hcm");
                      assert.equal(JSON.parse(manifest).buildId, buildId);
                      assert.deepEqual(
                        Object.keys(JSON.parse(payload)).sort(),
                        JSON.parse(manifest)
                          .files.map((f) => f.path)
                          .sort(),
                      );
                      if (loseResponse) throw Error("Unacknowledged publication");
                      return JSON.stringify({
                        status: "restart_required",
                        installedVersion: version,
                        installedBuildId: buildId,
                        changed: true,
                      });
                    },
                  };
                },
              },
            },
          },
        });
      },
      async close() {
        closed++;
        return true;
      },
    };
    const attempt = provisionKestrelComponent({ initialize: async () => {}, createEvaluator: () => evaluator });
    if (loseResponse) await assert.rejects(attempt, /Unacknowledged publication/);
    else assert.equal((await attempt).installedBuildId, buildId);
    assert.equal(stages, 1);
    assert.equal(closed, 1);
  }
});
