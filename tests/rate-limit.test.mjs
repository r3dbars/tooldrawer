import test from "node:test";
import assert from "node:assert/strict";
import {
  connectingIp,
  limited,
  limitHeaders,
  RATE_LIMIT_RETRY_AFTER_SEC,
} from "../src/worker/rate-limit.js";

function request(headers = {}) {
  return new Request("https://tooldrawer.app/api/events", { headers });
}

test("connecting IP comes only from CF-Connecting-IP and rejects injected keys", () => {
  assert.equal(connectingIp(request()), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "198.51.100.7" })), "198.51.100.7");
  assert.equal(connectingIp(request({
    "CF-Connecting-IP": "198.51.100.7",
    "X-Forwarded-For": "203.0.113.9, 198.51.100.7",
  })), "198.51.100.7");
  assert.equal(connectingIp(request({ "X-Forwarded-For": "203.0.113.9" })), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "198.51.100.7|visit" })), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "198.51.100.7, 203.0.113.9" })), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "127.0.0.01" })), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "999.1.1.1" })), "local");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "2001:db8::1" })), "2001:db8::1");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "::ffff:192.0.2.1" })), "::ffff:192.0.2.1");
  assert.equal(connectingIp(request({ "CF-Connecting-IP": "::::" })), "local");
});

test("limited fails open without a binding, 429s when spent, and 503s when the limiter throws", async () => {
  assert.equal(await limited(null, "k"), 0);
  assert.equal(await limited(undefined, "k"), 0);
  assert.equal(await limited({ limit: async () => ({ success: true }) }, "k"), 0);
  assert.equal(await limited({ limit: async () => ({ success: false }) }, "k"), 429);
  assert.equal(await limited({ limit: async () => ({}) }, "k"), 429);
  assert.equal(await limited({ limit: async () => { throw new Error("synthetic limiter failure"); } }, "k"), 503);
  const keys = [];
  await limited({ limit: async ({ key }) => { keys.push(key); return { success: true }; } }, "x".repeat(300));
  await limited({ limit: async ({ key }) => { keys.push(key); return { success: true }; } }, "");
  await limited({ limit: async ({ key }) => { keys.push(key); return { success: true }; } }, 12);
  assert.deepEqual(keys, ["invalid", "invalid", "invalid"]);
});

test("429 replies advertise the 60-second window; 503 does not", () => {
  assert.equal(RATE_LIMIT_RETRY_AFTER_SEC, 60);
  assert.equal(limitHeaders(429, { "Cache-Control": "no-store" })["Retry-After"], "60");
  assert.equal(limitHeaders(503, { "Cache-Control": "no-store" })["Retry-After"], undefined);
  const headers = new Headers({ "Cache-Control": "no-store" });
  limitHeaders(429, headers);
  assert.equal(headers.get("Retry-After"), "60");
});
