import assert from "node:assert/strict";
import { posix } from "node:path";
import { runInNewContext } from "node:vm";
import { runtimeTransport } from "./runtime-transport.mjs";

export function liveTransport(identity, hot = false) {
  return {
    filesRoot: "x-local://",
    ...identity,
    runtime: {
      registration: hot ? "hot" : "startup",
      restart: hot ? "recommended" : "none",
      loader: { active: 4, installed: 4 },
      installed: [identity.transportId],
      loaded: [identity.transportId],
      disabled: [],
    },
  };
}

// Only the server-owned installer action is exposed to the simulated SP-XML client.
export function installerFixture(stage, { age = 0, admin = true } = {}) {
  const files = new Map();
  const uploads = [];
  const runtime = runtimeTransport();
  const soap = {
    async initialize() {},
    async callMethod(lib, method, args) {
      if (method === "put_url_text_server") {
        const [url, source] = args;
        assert.equal(lib, "tools");
        assert.match(url, /^x-local:\/\/wt\/bt_install_[a-f0-9]{32}\.bs$/);
        assert.doesNotMatch(source, /\beval\s*\(/);
        assert.ok(!files.has(url));
        files.set(url, source);
        uploads.push(source);
        return true;
      }
      assert.deepEqual(args, []);
      if (method === "drop_self") return files.delete(lib);
      assert.equal(method, "run");
      const source = files.get(lib);
      const marker = source.indexOf("// BorisType runtime bootstrap");
      if (marker !== -1) {
        files.delete(lib);
        return runtime.eval(source.slice(marker, source.indexOf('\n}\n\n"META', marker)));
      }
      return runInNewContext(source + "\nrun()", {
        UrlToFilePath: (path) => path,
        GetFileModDate: (path) => {
          assert.ok(files.has(path));
          return 0;
        },
        DateDiff: () => age,
        DeleteFile: (path) => assert.equal(files.delete(path), true),
        AppDirectoryPath: () => "/hcm",
        FilePath: posix.join,
        EncodeJson: JSON.stringify,
        tools: {
          get_cur_user: () => ({ Name: "collaborator", access: { is_arm_admin: { Value: admin }, access_role: { Value: "admin" } } }),
          dotnet_host: {
            Object: {
              GetAssembly(path) {
                assert.match(path, /\/bootstrap\/BorisType.RuntimeBootstrap.B/);
                return {
                  CallClassStaticMethod(type, method, [root, manifest, payload]) {
                    assert.equal(files.size, 0);
                    assert.equal(root, "/hcm");
                    assert.equal(type, "BorisType.RuntimeBootstrap.KestrelInstaller");
                    assert.equal(method, "Stage");
                    const bundle = JSON.parse(manifest);
                    assert.deepEqual(Object.keys(JSON.parse(payload)).sort(), bundle.files.map((file) => file.path).sort());
                    return JSON.stringify(stage(bundle));
                  },
                };
              },
            },
          },
        },
      });
    },
  };
  return { soap, files, uploads };
}
