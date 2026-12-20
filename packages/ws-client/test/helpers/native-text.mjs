import assert from "node:assert/strict";

// Test fixtures only. Each invocation re-evaluates a read-only expression on an exclusive node.
export async function readNativeText(evaluator, expression, setup = "") {
  const step = 4096;
  let text = "";
  for (let start = 0; start < 4 * 1024 * 1024; start += step) {
    const part = await evaluator.eval(
      setup + "\nvar text = " + expression + "; return StrCharRangePos(text," + start + "," + (start + step) + ");",
    );
    assert.equal(typeof part, "string");
    text += part;
    if (part.length < step) return text;
  }
  throw new Error("Native fixture exceeds the test limit");
}
