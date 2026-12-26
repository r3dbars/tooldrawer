// A small JSON Schema checker for first-party tool input. It covers the
// keywords the catalog actually uses. Unknown keywords are ignored.

import { inputError } from "./errors.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(expected, value) {
  const types = Array.isArray(expected) ? expected : [expected];
  const actual = jsonType(value);
  return types.some((type) => type === actual || (type === "number" && actual === "integer"));
}

function fail(errors, path, message) {
  errors.push({ path, message });
}

function check(schema, value, path, errors) {
  if (schema === true || schema == null) return;
  if (schema === false) {
    fail(errors, path, "This value is not allowed.");
    return;
  }
  if (typeof schema !== "object" || Array.isArray(schema)) {
    fail(errors, path, "Invalid schema.");
    return;
  }

  if (schema.type !== undefined && !typeMatches(schema.type, value)) {
    const expected = Array.isArray(schema.type) ? schema.type.join(" or ") : schema.type;
    fail(errors, path, `${path} must be ${expected}.`);
    return;
  }

  if (Object.hasOwn(schema, "const") && !Object.is(schema.const, value)) {
    fail(errors, path, `${path} has the wrong value.`);
    return;
  }

  if (schema.enum && !schema.enum.some((item) => Object.is(item, value))) {
    fail(errors, path, `${path} must be one of the allowed values.`);
    return;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) {
      fail(errors, path, `${path} must be >= ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      fail(errors, path, `${path} must be <= ${schema.maximum}.`);
    }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      fail(errors, path, `${path} must be > ${schema.exclusiveMinimum}.`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      fail(errors, path, `${path} must be < ${schema.exclusiveMaximum}.`);
    }
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      fail(errors, path, `${path} is too short.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      fail(errors, path, `${path} is too long.`);
    }
    if (schema.format === "uuid" && !UUID.test(value)) {
      fail(errors, path, `${path} must be a UUID.`);
    }
    if (schema.pattern) {
      try {
        if (!new RegExp(schema.pattern).test(value)) fail(errors, path, `${path} has the wrong format.`);
      } catch {
        fail(errors, path, `${path} has an invalid pattern.`);
      }
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      fail(errors, path, `${path} has too few items.`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      fail(errors, path, `${path} has too many items.`);
    }
    if (schema.items !== undefined) {
      if (Array.isArray(schema.items)) {
        schema.items.forEach((itemSchema, index) => check(itemSchema, value[index], `${path}[${index}]`, errors));
      } else {
        value.forEach((item, index) => check(schema.items, item, `${path}[${index}]`, errors));
      }
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) {
        fail(errors, path, `${key} is required.`);
      }
    }
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (Object.hasOwn(properties, key)) {
        check(properties[key], item, path === "$" ? key : `${path}.${key}`, errors);
        continue;
      }
      if (schema.additionalProperties === false) {
        fail(errors, path === "$" ? key : `${path}.${key}`, `Unknown option "${key}".`);
      } else if (schema.additionalProperties && schema.additionalProperties !== true) {
        check(schema.additionalProperties, item, path === "$" ? key : `${path}.${key}`, errors);
      }
    }
  }

  if (schema.oneOf) {
    const matches = schema.oneOf.filter((branch) => validateJson(branch, value, path).ok).length;
    if (matches !== 1) fail(errors, path, `${path} does not match exactly one allowed shape.`);
  }
}

/** Check a value against a catalog-shaped JSON Schema. */
export function validateJson(schema, value, path = "$") {
  const errors = [];
  check(schema, value, path, errors);
  return { ok: errors.length === 0, errors };
}

/** Throw invalid_input on the first schema error. Never echo the value. */
export function assertJson(schema, value, path = "$") {
  const { errors } = validateJson(schema, value, path);
  if (!errors.length) return value;
  const first = errors[0];
  throw inputError(first.message, "Check this tool's schema.", { path: first.path });
}
