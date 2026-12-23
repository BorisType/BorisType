import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { processPackagesLinking } from "../build/core/linking/index.js";
import { collectStandaloneInitScripts, resolveXLocalPath } from "../build/core/pushing/init-scripts.js";

const cli = fileURLToPath(new URL("../build/index.js", import.meta.url));
const moduleName = "module:bt-startup-objects";

function put(root, name, content) {
  const target = path.join(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "btc-objects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  put(root, "package.json", '{"name":"example"}');
  return root;
}

function link(root, ...args) {
  const result = spawnSync(process.execPath, [cli, "link", "--external-runtime", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr + result.stdout);
}

function startup(root) {
  const dist = path.join(root, "dist");
  const scripts = collectStandaloneInitScripts(dist).filter((script) => script.name === moduleName);
  assert.equal(scripts.length, 1, "one startup entry registered for the entire release");
  const calls = [];
  runInNewContext(scripts[0].code, { LdsIsServer: false });
  runInNewContext(scripts[0].code, {
    LdsIsServer: true,
    OpenCodeLib(url) {
      assert.ok(fs.statSync(resolveXLocalPath(dist, url)).size > 0);
      return {
        BtLoadStartupObjects(urls) {
          for (const rootUrl of urls) {
            assert.match(rootUrl, /^x-local:\/\/wt\//);
            calls.push(resolveXLocalPath(dist, rootUrl));
          }
        },
      };
    },
  });
  return calls;
}

function componentInit(root, name, server = true, library = name, method = "init") {
  const dist = path.join(root, "dist");
  const directory = path.join(dist, "components", name);
  const source = fs.readFileSync(path.join(directory, "spxml", library + ".js"), "utf8");
  const ids = [];
  const events = [];
  const filepath = (url) => {
    const local = resolveXLocalPath(dist, url);
    assert.ok(local.startsWith(directory + path.sep), "component reads only its own files: " + url);
    return local;
  };
  const context = {
    LdsIsServer: server,
    UrlToFilePath: filepath,
    LoadFileData: (file) => fs.readFileSync(file, "utf8"),
    OpenCodeLib(url) {
      assert.ok(fs.statSync(filepath(url)).size > 0);
      return {
        BtLoadStartupObjects(urls) {
          events.push("objects");
          for (const url of urls) {
            for (const type of fs.readdirSync(filepath(url))) {
              ids.push(...fs.readdirSync(path.join(filepath(url), type)).map((n) => path.basename(n, ".xml")));
            }
          }
        },
      };
    },
    alert() {},
    bt: { require: () => events.push("main") },
    application: () => events.push("custom"),
  };
  runInNewContext(source + "\n" + method + "();", context);
  return { ids, events };
}

test("custom-fields alone have stable XML paths, validate before clean, and retire without deleting fields", (t) => {
  const root = project(t);
  const file = "custom-fields/subdivision/common.xml";
  const xml = "<subdivision><fields><field><name>bt_code</name><title>Код</title></field></fields></subdivision>";
  put(root, file, xml);
  link(root, "--clean");
  const [dir] = startup(root);
  const plan = path.join(dir, "..", file);
  assert.equal(fs.readFileSync(plan, "utf8"), xml);
  const loader = fs.readFileSync(path.join(dir, "../loader.js"), "utf8");
  put(root, file, xml.replace("title", "unknown").replace("/title", "/unknown"));
  const invalid = spawnSync(process.execPath, [cli, "link", "--clean", "--external-runtime"], { cwd: root, encoding: "utf8" });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stdout + invalid.stderr, /unknown/);
  assert.ok(fs.existsSync(plan));
  put(root, file, xml.replace("Код", "Новое"));
  link(root);
  assert.equal(startup(root)[0], dir);
  assert.equal(fs.readFileSync(plan, "utf8"), xml.replace("Код", "Новое"));
  assert.equal(fs.readFileSync(path.join(dir, "../loader.js"), "utf8"), loader);
  fs.unlinkSync(path.join(root, file));
  link(root);
  assert.ok(!fs.existsSync(path.join(root, "dist/wt/bt-startup-objects/init.xml")));
});

test("a custom field scope cannot be owned by both a standalone and a component", async (t) => {
  const root = project(t);
  const packages = [{ name: "app" }, { name: "comp" }];
  for (const [name, kind] of [
    ["app", "standalone"],
    ["comp", "component"],
  ]) {
    put(root, name + "/package.json", JSON.stringify({ name, version: "1.0.0", "ws:package": kind, "ws:name": name, main: "index.js" }));
    put(root, name + "/build/index.js", "function init() {}");
    put(
      root,
      name + "/custom-fields/subdivision/common.xml",
      "<subdivision><fields><field><name>x</name><title>X</title></field></fields></subdivision>",
    );
  }
  await assert.rejects(
    processPackagesLinking(root, packages, { externalRuntime: true }),
    /duplicate custom field scope subdivision\/common.xml/i,
  );
});

test("a component can ship a template together with its owner", (t) => {
  const root = project(t);
  put(root, "package.json", JSON.stringify({ name: "sample_c", "ws:package": "component", "ws:name": "sample_c" }));
  put(root, "objects/request_type/42.xml", "<request_type/>");
  put(root, "custom-fields/request_type/42.xml", "<request_type><sheets><sheet><id>p</id><title>T</title></sheet></sheets></request_type>");
  put(root, "dist/components/sample_c/bt-startup-objects/active.txt", "a".repeat(64));
  link(root, "--clean");
  const release = path.join(root, "dist/components/sample_c/bt-startup-objects");
  const dir = path.join(release, "objects");
  assert.deepEqual(fs.readdirSync(release).sort(), ["custom-fields", "loader.js", "objects"]);
  assert.ok(fs.existsSync(path.join(dir, "request_type/42.xml")));
  assert.ok(fs.existsSync(path.join(release, "custom-fields/request_type/42.xml")));
  assert.ok(!fs.existsSync(path.join(root, "dist/source/api_ext.xml")));
});

test("independent component releases survive overlays, including a component with only XML", (t) => {
  const install = project(t);
  const a = project(t);
  const b = project(t);
  for (const [root, name, id] of [
    [a, "sample_a", "11"],
    [b, "sample_b", "22"],
  ]) {
    put(root, "package.json", JSON.stringify({ name, "ws:package": "component", "ws:name": name }));
    put(root, "objects/role/" + id + ".xml", "<role/>");
    if (root === a) put(root, "build/spxml/sample_a.js", "function helper() { application(); }\nfunction init() { helper(); }");
    link(root, "--clean");
    assert.equal(fs.existsSync(path.join(root, "dist/source/api_ext.xml")), false);
    fs.cpSync(path.join(root, "dist/components", name), path.join(install, "dist/components", name), { recursive: true });
  }
  assert.deepEqual(componentInit(install, "sample_a"), { ids: ["11"], events: ["objects", "custom"] });
  assert.deepEqual(componentInit(install, "sample_a", true, "sample_a", "BtInitWithProjectXml"), {
    ids: ["11"],
    events: ["objects", "custom"],
  });
  assert.deepEqual(componentInit(install, "sample_a", false), { ids: [], events: ["custom"] });
  assert.deepEqual(componentInit(install, "sample_b"), { ids: ["22"], events: ["objects"] });

  const script = path.join(a, "dist/components/sample_a/spxml/sample_a.js");
  const initial = fs.readFileSync(script, "utf8");
  put(a, "objects/role/11.xml", '<role bt-mode="ignore"/>');
  put(a, "objects/role/33.xml", "<role/>");
  link(a);
  fs.cpSync(path.join(a, "dist/components/sample_a"), path.join(install, "dist/components/sample_a"), { recursive: true });
  assert.equal(fs.readFileSync(script, "utf8"), initial);
  const deployed = path.join(install, "dist/components/sample_a/bt-startup-objects");
  assert.deepEqual(fs.readdirSync(deployed).sort(), ["loader.js", "objects"]);
  assert.equal(fs.readFileSync(path.join(deployed, "objects/role/11.xml"), "utf8"), '<role bt-mode="ignore"/>');
  assert.deepEqual(componentInit(install, "sample_a"), { ids: ["11", "33"], events: ["objects", "custom"] });
  assert.deepEqual(componentInit(install, "sample_b").ids, ["22"]);

  fs.rmSync(path.join(a, "objects"), { recursive: true });
  link(a, "--clean");
  fs.cpSync(path.join(a, "dist/components/sample_a"), path.join(install, "dist/components/sample_a"), { recursive: true });
  assert.deepEqual(componentInit(install, "sample_a"), { ids: [], events: ["custom"] });
});

test("component XML preserves the native component.xml/js pair and runs its original init", (t) => {
  const root = project(t);
  put(root, "package.json", JSON.stringify({ name: "app", "ws:name": "app", "ws:package": "component" }));
  put(root, "objects/role/41.xml", "<role/>");
  const form = '<SPXML-INLINE-FORM CODE-LIB="1"><component><setting TYPE="string"/></component></SPXML-INLINE-FORM>';
  put(root, "build/spxml/component.xml", form);
  put(root, "build/spxml/component.js", "function init() { /* function init() {} */ application(); }");
  link(root);
  assert.deepEqual(componentInit(root, "app", true, "component"), { ids: ["41"], events: ["objects", "custom"] });
  assert.equal(fs.readFileSync(path.join(root, "dist/components/app/spxml/component.xml"), "utf8"), form);
  assert.ok(!fs.existsSync(path.join(root, "dist/components/app/spxml/app.xml")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "dist/components/app/package.json"))).dependencies, {
    "bt-runtime": "^0.0.0.0",
  });
});

test("a component excluded from the selected packages does not leak its XML into global startup", (t) => {
  const root = project(t);
  put(root, "package.json", JSON.stringify({ name: "omitted", "ws:package": "component", "ws:name": "omitted" }));
  put(root, "objects/role/12.xml", "<role/>");
  put(root, "btconfig.json", JSON.stringify({ linking: { packages: [{ name: "static", source: "static", target: "custom" }] } }));
  put(root, "static/asset.txt", "asset");
  link(root);
  assert.ok(!fs.existsSync(path.join(root, "dist/wt/bt-startup-objects")));
});

test("migrating a former global release to a component does not publish an empty site registry", (t) => {
  for (const flags of [[], ["--clean"]]) {
    const root = project(t);
    put(root, "objects/role/53.xml", "<role/>");
    link(root);
    assert.equal(startup(root).length, 1);
    put(root, "package.json", JSON.stringify({ name: "owner", "ws:name": "owner", "ws:package": "component" }));
    link(root, ...flags);
    assert.deepEqual(componentInit(root, "owner").ids, ["53"]);
    assert.equal(fs.existsSync(path.join(root, "dist/source/api_ext.xml")), false);
  }
});

test("component migration preserves unrelated registrations and detects a stale mapped registry before copying", (t) => {
  const root = project(t);
  put(root, "objects/role/53.xml", "<role/>");
  link(root);
  const relative = "source/api_ext.xml";
  const local = path.join(root, "dist", relative);
  const old = fs.readFileSync(local, "utf8");
  const site = "<api><name>module:site</name><libs><lib><path>x-local://wt/site/init.xml</path></lib></libs></api>";
  const mixed = old.replace("</apis>", site + "</apis>");
  put(root, "dist/" + relative, mixed);
  put(root, "site/" + relative, mixed);
  put(root, "package.json", JSON.stringify({ name: "owner", "ws:name": "owner", "ws:package": "component" }));
  put(root, "btconfig.json", JSON.stringify({ linking: { packages: [{ name: "." }, { name: "site", source: "site", target: "." }] } }));
  for (const args of [[], ["--clean"]]) {
    const result = spawnSync(process.execPath, [cli, "link", "--external-runtime", ...args], { cwd: root, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr + result.stdout, /module:bt-startup-objects.*source\/api_ext.xml/);
    assert.equal(fs.readFileSync(local, "utf8"), mixed);
    assert.ok(fs.existsSync(path.join(root, "dist/wt/bt-startup-objects/init.xml")));
  }
  fs.unlinkSync(path.join(root, "btconfig.json"));
  link(root);
  const migrated = fs.readFileSync(local, "utf8");
  assert.match(migrated, /module:site/);
  assert.ok(!migrated.includes(moduleName));
});

test("partial dev links keep the full registry when a component owns all XML", async (t) => {
  const root = project(t);
  const mapping = { name: "site", source: "site", target: "." };
  const packages = [mapping, { name: "first" }, { name: "second" }, { name: "comp" }];
  put(root, "btconfig.json", JSON.stringify({ linking: { packages } }));
  put(root, "site/source/api_ext.xml", "<api_ext><apis><api><name>module:site</name><libs/></api></apis></api_ext>");
  for (const name of ["first", "second"]) {
    put(root, name + "/package.json", JSON.stringify({ name, "ws:name": name, "ws:package": "standalone", main: "index.js" }));
    put(root, name + "/build/index.js", "function init() {}");
  }
  put(root, "comp/package.json", JSON.stringify({ name: "comp", "ws:name": "comp", "ws:package": "component" }));
  put(root, "comp/objects/role/55.xml", "<role/>");
  link(root, "--clean");
  const registry = path.join(root, "dist/source/api_ext.xml");
  const full = fs.readFileSync(registry, "utf8");
  for (const name of ["first", "second", "site"]) assert.ok(full.includes("module:" + name), name);
  assert.ok(!full.includes(moduleName));
  for (const config of [packages[1], mapping]) {
    await processPackagesLinking(root, [config], { externalRuntime: true, devMode: true });
    assert.equal(fs.readFileSync(registry, "utf8"), full);
  }
});

test("a rejected native initializer leaves the previous linked initializer usable", async (t) => {
  const root = project(t);
  put(root, "package.json", JSON.stringify({ name: "app", "ws:name": "app", "ws:package": "component" }));
  put(root, "objects/role/55.xml", "<role/>");
  put(root, "build/spxml/app.js", "function init() { application(); }");
  link(root);
  put(root, "build/spxml/app.js", "function BtInitWithProjectXml() {}");
  await assert.rejects(processPackagesLinking(root, [{ name: "." }], { externalRuntime: true }), /reserved startup method/);
  put(root, "build/spxml/app.js", Buffer.from([0xff, 0xfe, 0x41, 0x00]));
  await assert.rejects(processPackagesLinking(root, [{ name: "." }], { externalRuntime: true }), /Expected UTF-8/);
  assert.deepEqual(componentInit(root, "app"), { ids: ["55"], events: ["objects", "custom"] });
});

test("a static overlay cannot silently replace a component's startup method", async (t) => {
  const root = project(t);
  put(root, "comp/package.json", JSON.stringify({ name: "app", "ws:name": "app", "ws:package": "component" }));
  put(root, "comp/objects/role/55.xml", "<role/>");
  put(root, "static/spxml/app.js", "function init() { application(); }");
  const overlay = { name: "static", source: "static", target: "components/app" };
  await assert.rejects(
    processPackagesLinking(root, [{ name: "comp" }, overlay], { externalRuntime: true }),
    /spxml.*(source|initializer)/i,
  );
  assert.ok(!fs.existsSync(path.join(root, "dist/components/app")));
});

test("two components cannot publish releases into the same installation directory", async (t) => {
  const root = project(t);
  for (const [name, id] of [
    ["first", "11"],
    ["second", "22"],
  ]) {
    put(root, name + "/package.json", JSON.stringify({ name, "ws:package": "component", "ws:name": "shared" }));
    put(root, name + "/objects/role/" + id + ".xml", "<role/>");
  }
  await assert.rejects(
    processPackagesLinking(root, [{ name: "first" }, { name: "second" }], { externalRuntime: true }),
    /component.*destination|component.*output/i,
  );
  assert.ok(!fs.existsSync(path.join(root, "dist/components/shared")));
});

test("objects-only project relinks into a stable path and cleans up stale local XML", (t) => {
  const root = project(t);
  const object = "objects/cost_center/9007199254740993.xml";
  const bytes = Buffer.from("\uFEFF<cost_center><name>Центр</name></cost_center>\r\n");
  put(root, object, bytes);
  put(root, "objects/cost_center/11.xml", "<cost_center/>");
  link(root);
  const [first] = startup(root);
  assert.deepEqual(fs.readFileSync(path.join(first, "cost_center/9007199254740993.xml")), bytes);

  fs.unlinkSync(path.join(root, "objects/cost_center/11.xml"));
  link(root);
  const [next] = startup(root);
  assert.equal(first, next);
  assert.equal(first, path.join(root, "dist/wt/bt-startup-objects/objects"));
  assert.deepEqual(fs.readdirSync(path.dirname(first)).sort(), ["init.xml", "loader.js", "objects"]);
  assert.deepEqual(fs.readdirSync(path.join(next, "cost_center")), ["9007199254740993.xml"]);

  fs.rmSync(path.join(root, "objects"), { recursive: true });
  link(root, "--clean");
  assert.deepEqual(collectStandaloneInitScripts(path.join(root, "dist")), []);
  assert.ok(fs.existsSync(path.join(root, "dist/source/api_ext.xml")), "overwrite the former registration on an overlay deploy");
  link(root, "--clean");
  assert.ok(fs.existsSync(path.join(root, "dist/source/api_ext.xml")));
});

test("a mixed build assigns component XML to its own init and preserves global startup on incremental link", async (t) => {
  const root = project(t);
  const packages = [{ name: "app" }, { name: "comp" }];
  put(root, "btconfig.json", JSON.stringify({ linking: { packages } }));
  for (const [pkg, kind] of [
    ["app", "standalone"],
    ["comp", "component"],
  ]) {
    put(root, pkg + "/package.json", JSON.stringify({ name: pkg, version: "1.0.0", "ws:name": pkg, "ws:package": kind, main: "index.js" }));
    put(root, pkg + "/build/index.js", "function init() {}");
  }
  const custom = '<SPXML-INLINE-FORM><OnInit PROPERTY="1" EXPR="MyCustomInit()"/></SPXML-INLINE-FORM>';
  put(root, "app/build/init.xml", custom);
  for (const [dir, id] of [
    [".", "1"],
    ["app", "2"],
    ["comp", "3"],
  ]) {
    put(root, dir + "/objects/cost_center/" + id + ".xml", "<cost_center/>");
  }
  link(root);
  const assertLinked = () => {
    const allIds = startup(root).flatMap((base) => fs.readdirSync(path.join(base, "cost_center")));
    assert.deepEqual(allIds.sort(), ["1.xml", "2.xml"]);
    assert.deepEqual(componentInit(root, "comp").ids, ["3"]);
    assert.equal(fs.readFileSync(path.join(root, "dist/wt/app/init.xml"), "utf8"), custom);
    assert.ok(collectStandaloneInitScripts(path.join(root, "dist")).some((s) => s.code === "MyCustomInit()"));
  };
  assertLinked();
  await processPackagesLinking(root, [packages[1]], {
    externalRuntime: true,
    devMode: true,
    changedFiles: [path.join(root, "comp/build/index.js")],
  });
  assertLinked();

  put(root, "comp/objects/training/2.xml", "<training/>");
  await assert.rejects(processPackagesLinking(root, packages, { externalRuntime: true }), /duplicate.*2/i);
  assertLinked();
});

test("a user-owned destination and API name survive a startup output collision", async (t) => {
  const root = project(t);
  const custom = "application file";
  put(root, "objects/cost_center/5.xml", "<cost_center/>");
  put(root, "dist/wt/bt-startup-objects/init.xml", custom);
  await assert.rejects(processPackagesLinking(root, [], { externalRuntime: true }), /collision|already exists|reserved/i);
  assert.equal(fs.readFileSync(path.join(root, "dist/wt/bt-startup-objects/init.xml"), "utf8"), custom);

  fs.rmSync(path.join(root, "dist/wt/bt-startup-objects"), { recursive: true });
  put(
    root,
    "app/package.json",
    JSON.stringify({ name: "app", "ws:name": "app", "ws:package": "standalone", "ws:apiext": { name: moduleName, libs: ["custom.xml"] } }),
  );
  put(root, "app/build/custom.xml", custom);
  await assert.rejects(processPackagesLinking(root, [{ name: "app" }], { externalRuntime: true }), /collision|already exists|reserved/i);
});

test("startup augments a supplied API registry and preserves its custom library", async (t) => {
  const root = project(t);
  put(root, "btconfig.json", JSON.stringify({ linking: { packages: [{ name: "static", source: "static", target: "." }] } }));
  put(
    root,
    "static/source/api_ext.xml",
    "<api_ext><apis><api><name>module:user</name><libs><lib><path>x-local://wt/user/init.xml</path></lib></libs></api></apis></api_ext>",
  );
  put(root, "static/wt/user/init.xml", '<SPXML-INLINE-FORM><OnInit PROPERTY="1" EXPR="Custom()"/></SPXML-INLINE-FORM>');
  put(root, "objects/cost_center/12.xml", "<cost_center/>");
  link(root);
  assert.deepEqual(
    collectStandaloneInitScripts(path.join(root, "dist")).map((s) => s.name),
    [moduleName, "module:user"],
  );
  link(root);
  assert.equal(startup(root).length, 1);
  put(root, "objects/other/12.xml", "<other/>");
  await assert.rejects(
    processPackagesLinking(root, [{ name: "static", source: "static", target: "." }], { externalRuntime: true }),
    /duplicate.*12/i,
  );
  assert.equal(startup(root).length, 1);
  fs.rmSync(path.join(root, "objects"), { recursive: true });
  link(root);
  assert.deepEqual(
    collectStandaloneInitScripts(path.join(root, "dist")).map((s) => s.code),
    ["Custom()"],
  );
});

test("link without startup files leaves an ordinary component and its user-owned destination alone", async (t) => {
  const root = project(t);
  put(root, "package.json", JSON.stringify({ name: "empty", version: "1.0.0", "ws:name": "empty", "ws:package": "component" }));
  put(root, "build/asset.txt", "user data");
  put(root, "dist/wt/bt-startup-objects/custom.txt", "keep");
  put(root, "objects/exported-center.xml", "<cost_center/>");
  await processPackagesLinking(root, [{ name: "." }], { externalRuntime: true });
  assert.deepEqual(fs.readdirSync(path.join(root, "dist/wt/bt-startup-objects")), ["custom.txt"]);
  assert.equal(fs.existsSync(path.join(root, "dist/source/api_ext.xml")), false);
  assert.equal(fs.readFileSync(path.join(root, "dist/components/empty/asset.txt"), "utf8"), "user data");
});

test("an explicitly listed current package can contain just objects", (t) => {
  const root = project(t);
  put(root, "btconfig.json", JSON.stringify({ linking: { packages: [{ name: "." }] } }));
  put(root, "objects/cost_center/12.xml", "<cost_center/>");
  link(root);
  assert.equal(startup(root).length, 1);
});

test("a fresh checkout can retire the server's prior object release by keeping an empty objects directory", (t) => {
  const root = project(t);
  put(root, "objects/.gitkeep", "");
  link(root);
  const dist = path.join(root, "dist");
  assert.ok(fs.existsSync(path.join(dist, "source/api_ext.xml")));
  assert.deepEqual(collectStandaloneInitScripts(dist), []);
  assert.equal(fs.existsSync(path.join(dist, "wt/bt-startup-objects")), false);
});

test("failed relink preserves the active startup when a new package targets its init.xml", async (t) => {
  const root = project(t);
  put(root, "objects/cost_center/1.xml", "<cost_center/>");
  link(root);
  const original = startup(root);
  put(root, "static/custom.xml", "<custom/>");
  const collision = { name: "static", source: "static/custom.xml", target: "wt/bt-startup-objects/init.xml" };
  await assert.rejects(processPackagesLinking(root, [collision], { externalRuntime: true }), /collision/i);
  assert.deepEqual(startup(root), original);
});

test("a supplied empty API root can receive the startup entry", (t) => {
  const root = project(t);
  put(root, "btconfig.json", JSON.stringify({ linking: { source: "static", target: "source" } }));
  put(root, "static/api_ext.xml", "<api_ext/>");
  put(root, "objects/cost_center/1.xml", "<cost_center/>");
  link(root);
  assert.equal(startup(root).length, 1);
});
