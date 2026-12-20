import assert from "node:assert/strict";
import { test } from "node:test";
import { WshcmApi } from "../build/index.js";

const carrier = (value = { integer: "-7" }) => ({ ok: true, value });

test("SDK execute returns only the typed value with one evaluation", async () => {
  let calls = 0;
  const code = 'var text = "Я中👋\\r\\n"; return -7; // ${codeLiteral} $&';
  const api = new WshcmApi({
    directPlatformCall: async (route, input) => {
      calls++;
      assert.equal(route, "execute");
      assert.deepEqual(input, { code });
      return JSON.stringify(
        carrier({
          entries: [
            ['"id"', { integer: "-9007199254740993" }],
            ['"score"', 1],
            ['"text"', '"  Я中👋\\r\\n  "'],
            ['"missing"', { special: "undefined" }],
          ],
        }),
      );
    },
  });
  assert.equal(typeof api.execute, "function");
  assert.deepEqual(await api.execute({ code }), {
    ok: true,
    value: { id: -9007199254740993n, score: 1, text: "  Я中👋\r\n  ", missing: undefined },
  });
  assert.equal(calls, 1);
});

test("SDK execute preserves undefined return independently of null", async () => {
  for (const value of [undefined, null]) {
    const result = await new WshcmApi({
      directPlatformCall: async () => JSON.stringify(carrier(value === null ? null : { special: "undefined" })),
    }).execute({ code: "var n = 1;" });
    assert.equal(result.value, value);
    assert.ok(Object.hasOwn(result, "value"));
  }
});

for (const phase of ["execution", "result"]) {
  test(`SDK execute preserves the native error in phase ${phase}`, async () => {
    const api = new WshcmApi({
      directPlatformCall: async () =>
        JSON.stringify({
          ok: false,
          error: { phase, message: '"Native failure\\r\\n(eval, line 2)"' },
        }),
    });
    assert.deepEqual(await api.execute({ code: "throw 'failure';" }), {
      ok: false,
      error: { phase, message: "Native failure\r\n(eval, line 2)" },
    });
  });
}

for (const input of [
  {},
  { code: " " },
  { code: "\0" },
  { code: "\ud800" },
  { code: "中".repeat(21846) },
  { code: "return 1;", timeout: 1 },
  null,
]) {
  test(`SDK execute validates input before server execution: ${JSON.stringify(input).slice(0, 65)}`, async () => {
    const api = new WshcmApi({ directPlatformCall: async () => assert.fail("Invalid input reached HCM") });
    await assert.rejects(api.execute(input));
  });
}

for (const response of [
  undefined,
  "not an envelope",
  { ...carrier(), ok: "yes" },
  { ok: true },
  { ...carrier(), error: { phase: "execution", message: '"bad"' } },
  { ok: false, error: { phase: "execution", message: 3 } },
  carrier({
    entries: [
      ['"duplicate"', { integer: "1" }],
      ['"duplicate"', { integer: "2" }],
    ],
  }),
  carrier('"' + "x".repeat(262145) + '"'),
]) {
  test("SDK execute rejects malformed/oversized replies with an unknown execution outcome", async () => {
    let calls = 0;
    const api = new WshcmApi({
      directPlatformCall: async () => {
        calls++;
        return JSON.stringify(response);
      },
    });
    await assert.rejects(api.execute({ code: "return 1;" }), (error) => {
      assert.equal(error.details.phase, "response");
      assert.equal(error.details.executionStatus, "unknown");
      return true;
    });
    assert.equal(calls, 1);
  });
}

test("SDK execute reports transport failure as unknown and never retries", async () => {
  let calls = 0;
  const api = new WshcmApi({
    directPlatformCall: async () => {
      calls++;
      throw new Error("request timed out");
    },
  });
  await assert.rejects(api.execute({ code: "return 1;" }), (error) => {
    assert.equal(error.details.phase, "transport");
    assert.equal(error.details.executionStatus, "unknown");
    assert.match(error.message, /timed out/);
    return true;
  });
  assert.equal(calls, 1);
});

test("explicit pre-dispatch failure preserves a known unstarted execute/save", async () => {
  const sdk = await import("../build/index.js");
  assert.equal(typeof sdk.WshcmDispatchError, "function");
  for (const dispatched of [false, true]) {
    const cause = new sdk.WshcmDispatchError("HCM unavailable", dispatched);
    const api = new WshcmApi({
      directPlatformCall: async () => {
        throw cause;
      },
    });
    await assert.rejects(api.execute({ code: "return 1;" }), (err) => {
      assert.equal(err.details.executionStatus, dispatched ? "unknown" : "not_started");
      assert.equal(err.cause, cause);
      return true;
    });
    await assert.rejects(
      api.objects.save({ mode: "create", formUrl: "x-local://wtv/wtv_cost_center.xmd", xml: "<cost_center/>" }),
      (err) => {
        assert.equal(err.details.writeStatus, dispatched ? "unknown" : "not_attempted");
        assert.equal(err.cause, cause);
        return true;
      },
    );
  }
});
