// Fixture flow for tests/gate-scores.test.mjs. The file name and the @voice tag name registry tools.
import { test, expect } from "@playwright/test";

test("passes", () => expect(1).toBe(1));
test("passes on retry", { tag: "@voice" }, ({}, info) => expect(info.retry).toBe(1));
test("fails", { tag: "@voice" }, () => expect(1).toBe(2));
test.skip("is skipped", () => {});
