import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertJson, validateJson } from "../src/core/json-schema.mjs";

const input = {
  type: "object",
  additionalProperties: false,
  required: ["inputPath"],
  properties: {
    inputPath: { type: "string", minLength: 1 },
    count: { type: "integer", minimum: 0, maximum: 10, exclusiveMinimum: -1 },
    pace: { type: "number", exclusiveMinimum: 0, maximum: 2 },
    tag: { type: "string", minLength: 1, maxLength: 4, pattern: "^[a-z]+$" },
    takeId: { type: "string", format: "uuid" },
    flag: { type: "boolean" },
    kind: { type: "string", enum: ["a", "b"] },
    note: { type: ["string", "null"] },
    queries: { type: "array", minItems: 1, maxItems: 2, items: { type: "string", minLength: 1 } },
  },
};

describe("validateJson", () => {
  it("accepts a complete object and rejects extra keys", () => {
    assert.equal(validateJson(input, { inputPath: "a.txt", count: 2 }).ok, true);
    assert.equal(validateJson(input, { inputPath: "a.txt", extra: true }).ok, false);
    assert.match(validateJson(input, { inputPath: "a.txt", extra: true }).errors[0].message, /Unknown option "extra"/);
  });

  it("enforces required, types, enums and ranges without echoing values", () => {
    assert.equal(validateJson(input, {}).ok, false);
    assert.match(validateJson(input, {}).errors[0].message, /inputPath is required/);
    assert.equal(validateJson(input, { inputPath: "a.txt", count: 1.5 }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", count: 11 }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", pace: 0 }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", pace: 1.25 }).ok, true);
    assert.equal(validateJson(input, { inputPath: "a.txt", tag: "toolong" }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", tag: "AB" }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", tag: "ab" }).ok, true);
    assert.equal(validateJson(input, { inputPath: "a.txt", kind: "c" }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", note: null }).ok, true);
    assert.equal(validateJson(input, { inputPath: "a.txt", takeId: "not-a-uuid" }).ok, false);
    assert.equal(validateJson(input, { inputPath: "a.txt", takeId: "123e4567-e89b-12d3-a456-426614174000" }).ok, true);
    const dumped = JSON.stringify(validateJson(input, { inputPath: "secret-script", tag: "TOOLONG" }));
    assert.doesNotMatch(dumped, /secret-script/);
  });

  it("checks arrays, const, oneOf and schema false", () => {
    assert.equal(validateJson(input, { inputPath: "a.txt", queries: ["x"] }).ok, true);
    assert.equal(validateJson(input, { inputPath: "a.txt", queries: [] }).ok, false);
    assert.equal(validateJson({ const: "speak" }, "speak").ok, true);
    assert.equal(validateJson({ const: "speak" }, "cutout").ok, false);
    assert.equal(validateJson({ oneOf: [{ const: 1 }, { const: 2 }] }, 1).ok, true);
    assert.equal(validateJson({ oneOf: [{ const: 1 }, { const: 2 }] }, 3).ok, false);
    assert.equal(validateJson({ type: "object", properties: { text: false } }, { text: "no" }).ok, false);
    assert.equal(validateJson({ type: "object", properties: { text: false } }, {}).ok, true);
  });

  it("assertJson throws invalid_input", () => {
    assert.throws(() => assertJson(input, {}), { code: "invalid_input" });
    assert.equal(assertJson(input, { inputPath: "a.txt" }).inputPath, "a.txt");
  });
});
