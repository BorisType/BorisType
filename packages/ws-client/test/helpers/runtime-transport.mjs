import assert from "node:assert/strict";
import { posix } from "node:path";
import { runInNewContext } from "node:vm";

/** External HCM transport double. Executes real BS templates as JS; no native/.NET semantics claimed. */
export function runtimeTransport(options = {}) {
  const files = new Map();
  const calls = [];
  const transport = {
    files,
    calls,
    async eval(script) {
      assert.match(script, /^\/\/ BorisType runtime bootstrap v1/);
      calls.push("bootstrap");
      const result = runInNewContext(`(function(){${script}})()`, {
        ParseJson: JSON.parse,
        EncodeJson: JSON.stringify,
        ArrayCount: (items) => items.length,
        AppDirectoryPath: () => "/WebsoftServer",
        FilePath: posix.join,
        ObtainDirectory() {},
        FilePathExists: (path) => files.has(path),
        PutFileData(path, bytes) {
          if (options.uploadError) throw new Error("Permission denied during helper upload");
          assert.ok(!files.has(path), "Helper upload must use a unique temporary path");
          files.set(path, Buffer.from(bytes));
        },
        MoveFile(source, destination) {
          files.set(destination, files.get(source));
          files.delete(source);
        },
        DeleteFile(path) {
          files.delete(path);
        },
        LoadFileData: (path) => {
          assert.ok(files.has(path));
          return files.get(path);
        },
        Base64Decode: (value) => Buffer.from(value, "base64"),
        Base64Encode: (value) => Buffer.from(value).toString("base64"),
      });
      if (options.afterBootstrap) return options.afterBootstrap(result, transport);
      return result;
    },
  };
  return transport;
}
