import { readFileSync } from "node:fs";
const library = readFileSync(new URL("../resources/kestrel/release/spxml/xquery.bs", import.meta.url), "utf8");
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
const adapter = await import("../build/xquery.js").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});

// This executes the actual BS template in a JS double; native C checks are separate.
function evaluatorFor(items, observe = () => {}) {
  return {
    async directPlatformCall(route, { query, maxRows }) {
      assert.equal(route, "xquery");
      const context = {
        XQuery(query) {
          observe(query);
          return items;
        },
        ArrayRange: (array, start, count) => array.slice(start, start + count),
        ArraySelectAll: (array) => Array.from(array),
        ArrayCount: (array) => array.length,
        DataType(value) {
          if (value === null) return "null";
          if (typeof value === "bigint") return "integer";
          if (typeof value === "number") return "real";
          if (typeof value === "boolean") return "bool";
          return typeof value;
        },
        ObjectType(value) {
          if (value instanceof Box) return "BmObject";
          if (value instanceof XmlDocument) return "XmDoc";
          return value?.__xml ? "XmElem" : Array.isArray(value) ? "JsArray" : "JsObject";
        },
        GetObjectProperty: (value, name) => value[name],
        EncodeJson: (value) =>
          JSON.stringify(value, (_, child) =>
            typeof child === "bigint" ? child.toString() : Object.is(child, -0) ? JSON.rawJSON("-0") : child,
          ) ?? "{}",
        StrLeftCharRange: (s, count) => s.slice(0, count),
        StrCharCount: (value) => [...value].length,
      };
      return vm.runInNewContext(
        library + "\nBtQueryJson(query, maxRows)",
        { ...context, query, maxRows, StrSignedInt: String, StrLowerCase: (s) => s.toLowerCase() },
        { timeout: 2000 },
      );
    },
  };
}

class Box {
  constructor(value) {
    this.toJSON = () => value;
  }
}

test("only JSON strings cross the projection as native boxed scalars", async () => {
  const id = "1105387902724063494";
  const text = 'Я"\\\r\n';
  const rows = [new Box(id), { items: [new Box(text), new Box("2026-12-05")] }];
  const result = await adapter.executeXQuery(evaluatorFor(rows), "query");
  assert.deepEqual(result.rows, [id, { items: [text, "2026-12-05"] }]);
  for (const invalid of [null, 42, [], { key: "value" }]) {
    await assert.rejects(adapter.executeXQuery(evaluatorFor([new Box(invalid)]), "query"), /unsupported object/);
  }
});

class XmlDocument {
  constructor(root) {
    this.TopElem = root;
  }
}

function xml(name, type, value, children = [], multi = false) {
  const node = { __xml: true, Name: name, Type: type, ChildNum: children.length, IsMultiElem: multi };
  Object.defineProperty(node, "Value", {
    get() {
      assert.equal(children.length, 0);
      assert.notEqual(type, "");
      return value;
    },
  });
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    node[index] = child;
    if (!Object.hasOwn(node, child.Name)) Object.defineProperty(node, child.Name, { value: { IsMultiElem: child.IsMultiElem } });
  }
  return node;
}

test("public helper projects native typed XML fields and escaped strings", async () => {
  assert.equal(typeof adapter.executeXQuery, "function");
  const row = xml("row", "", undefined, [
    xml("id", "integer", 9007199254740993n),
    xml("score", "real", 1),
    xml("name", "string", 'Я中👋\r\n"\\'),
    xml("missing", "integer", null),
    xml("empty", "string", ""),
    xml("nested", "string", undefined, [xml("flag", "bool", true)]),
    xml("blank", "", undefined),
    xml("item", "string", "one"),
    xml("item", "string", "two"),
    xml("singleton", "integer", 4n, [], true),
  ]);
  assert.deepEqual(await adapter.executeXQuery(evaluatorFor([row]), "sql:SELECT ..."), {
    rows: [
      {
        id: 9007199254740993n,
        score: 1,
        name: 'Я中👋\r\n"\\',
        missing: null,
        empty: "",
        nested: { flag: true },
        blank: {},
        item: ["one", "two"],
        singleton: [4n],
      },
    ],
    returnedRows: 1,
    truncated: false,
    limitReason: null,
  });
});

test("a document projects like its root at any depth; ordinary TopElem fields are preserved", async () => {
  const root = xml("row", "", undefined, [xml("id", "integer", 9007199254740993n)]);
  const doc = new XmlDocument(root);
  const { rows } = await adapter.executeXQuery(evaluatorFor([doc, root, { nested: [doc], TopElem: "user field" }]), "documents");
  const expected = { id: 9007199254740993n };
  assert.deepEqual(rows, [expected, expected, { nested: [expected], TopElem: "user field" }]);
});

test("query reaches XQuery unchanged as data and metadata bounds whole rows", async () => {
  const query = "sql: SELECT '\"\\\r\n${query}中👋\u2028\u2029";
  let received;
  assert.deepEqual(
    await adapter.executeXQuery(
      evaluatorFor([1n, 2n, 3n], (value) => {
        received = value;
      }),
      query,
      { maxRows: 2 },
    ),
    {
      rows: [1n, 2n],
      returnedRows: 2,
      truncated: true,
      limitReason: "rows",
    },
  );
  assert.equal(received, query);
  assert.deepEqual(await adapter.executeXQuery(evaluatorFor([]), "empty"), {
    rows: [],
    returnedRows: 0,
    truncated: false,
    limitReason: null,
  });
  assert.equal((await adapter.executeXQuery(evaluatorFor(Array.from({ length: 101 }, () => 1n)), "defaults")).returnedRows, 100);
});

test("ordinary records, arrays and hazardous field names reconstruct safely", async () => {
  const record = JSON.parse('{"__proto__":{"polluted":"safe"},"bad alias":"x","entries":[1,2],"constructor":null}');
  const result = await adapter.executeXQuery(evaluatorFor([record, undefined, null, false, -0]), "plain");
  assert.deepEqual(result.rows, [record, undefined, null, false, -0]);
  assert.equal(Object.getPrototypeOf(result.rows[0]), Object.prototype);
  assert.equal(Object.hasOwn(result.rows[0], "__proto__"), true);
  assert.equal({}.polluted, undefined);
});

test("output truncation excludes an entire oversized row", async () => {
  const result = await adapter.executeXQuery(evaluatorFor(["ok", "x".repeat(65000), "later"]), "bounded");
  assert.deepEqual(result, { rows: ["ok"], returnedRows: 1, truncated: true, limitReason: "output" });
});

test("input validation happens before invoking the evaluator", async () => {
  const evaluator = {
    directPlatformCall() {
      assert.fail("invalid input reached server");
    },
  };
  for (const query of ["", "  ", "\0", "\ud800", "中".repeat(21846), 1]) {
    await assert.rejects(adapter.executeXQuery(evaluator, query), /query/i);
  }
  for (const maxRows of [0, -1, 1.5, 1001, NaN, "1", null]) {
    await assert.rejects(adapter.executeXQuery(evaluator, "valid", { maxRows }), /maxRows/i);
  }
});

test("depth and total projected values have finite limits", async () => {
  let deep = 1n;
  for (let i = 0; i < 34; i++) deep = [deep];
  await assert.rejects(adapter.executeXQuery(evaluatorFor([deep]), "depth"), /depth/i);
  await assert.rejects(adapter.executeXQuery(evaluatorFor([Array.from({ length: 10001 }, () => 1n)]), "values"), /values/i);
});

test("malformed carrier/envelope is rejected without coercion", async () => {
  const valid = { rows: [], returnedRows: 0, truncated: false, limitReason: null };
  const invalid = [
    null,
    "",
    { ...valid, returnedRows: 1 },
    { ...valid, returnedRows: "0" },
    { ...valid, truncated: true },
    { ...valid, extra: true },
    { ...valid, rows: ["not encoded"], returnedRows: 1 },
    { ...valid, rows: ["123"], returnedRows: 1 },
    {
      ...valid,
      rows: [
        {
          entries: [
            ['"x"', 1n],
            ['"x"', 2n],
          ],
        },
      ],
      returnedRows: 1,
    },
    { ...valid, rows: [{ entries: [], extra: true }], returnedRows: 1 },
    { ...valid, rows: [{ entries: [['"x"']] }], returnedRows: 1 },
    { ...valid, rows: [{ entries: [["1", 1n]] }], returnedRows: 1 },
    { ...valid, rows: [], truncated: true, limitReason: "rows" },
    { ...valid, rows: ['"' + "x".repeat(262145) + '"'], returnedRows: 1 },
  ];
  for (const response of invalid) {
    await assert.rejects(
      adapter.executeXQuery(
        {
          async directPlatformCall() {
            return JSON.stringify(response, (_, v) => (typeof v === "bigint" ? { integer: String(v) } : v));
          },
        },
        "valid",
      ),
      /XQuery|carrier|response|limit|encoded/i,
    );
  }
});

test("server errors propagate with one attempt", async () => {
  let calls = 0;
  const expected = new Error("native failure");
  await assert.rejects(
    adapter.executeXQuery(
      {
        async directPlatformCall() {
          calls++;
          throw expected;
        },
      },
      "valid",
    ),
    (error) => error === expected,
  );
  assert.equal(calls, 1);
});

test("carrier arrays cannot smuggle sparse fields or accessors", async () => {
  const sparse = new Array(1);
  const extra = [];
  extra.unknown = 1;
  const accessor = [];
  Object.defineProperty(accessor, "0", {
    get() {
      assert.fail("carrier getter must not execute");
    },
    enumerable: true,
  });
  const pair = ['"key"', 1n];
  Object.defineProperty(pair, "0", {
    get() {
      assert.fail("entry getter must not execute");
    },
    enumerable: true,
  });
  const { carrierArray, projectionDecoder } = await import("../build/value-projection.js");
  for (const rows of [sparse, extra, accessor]) assert.equal(carrierArray(rows), false);
  for (const entries of [sparse, extra, [pair]]) assert.throws(() => projectionDecoder()({ entries }, 0), /carrier/);
});

test("decoded JSON size is bounded even when escaping expands text", async () => {
  const response = { rows: [JSON.stringify("\u0001".repeat(50000))], returnedRows: 1, truncated: false, limitReason: null };
  await assert.rejects(
    adapter.executeXQuery(
      {
        async directPlatformCall() {
          return JSON.stringify(response);
        },
      },
      "bounded",
    ),
    /JSON-compatible output exceeds/,
  );
});

test("direct query sends text as data and decodes exact int64 and tagged special values", async () => {
  const query = "for $c in cost_centers return $c/Fields('id')";
  let calls = 0;
  const results = [
    {
      rows: [
        {
          entries: [
            ['"id"', { integer: "9223372036854775807" }],
            ['"unused"', { special: "undefined" }],
          ],
        },
      ],
      returnedRows: 1,
      truncated: false,
      limitReason: null,
    },
    { rows: [], returnedRows: "0", truncated: false, limitReason: null },
  ];
  const evaluator = {
    eval: () => assert.fail("unexpected evaluator dispatch"),
    async directPlatformCall(route, args) {
      assert.equal(route, "xquery");
      assert.deepEqual(args, { query, maxRows: 100 });
      return JSON.stringify(results[calls++]);
    },
  };
  assert.deepEqual((await adapter.executeXQuery(evaluator, query)).rows, [{ id: 9223372036854775807n, unused: undefined }]);
  await assert.rejects(adapter.executeXQuery(evaluator, query), /row count/);
  assert.equal(calls, 2);
});
