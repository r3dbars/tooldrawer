// How each kind of device is treated, by every rule that asks what device it is.
import test from "node:test";
import assert from "node:assert/strict";
import { handheld, limitedDevice, shortRecordings, slowConnection } from "../src/tools/device.js";
import { loadsEarly } from "../src/tools/capabilities.js";
import { helperCount } from "../src/tools/engine.js";
import { cutoutThreads, upscaleThreads } from "../src/tools/inference.js";
import { threadCount } from "../src/tools/edit-video/precise.js";

const windows = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0, deviceMemory: 8, hardwareConcurrency: 12 };
const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0, hardwareConcurrency: 12 };
const devices = {
  "Windows laptop": windows,
  "Windows laptop with a touch screen": { ...windows, maxTouchPoints: 10 },
  "Windows laptop with 4 GB": { ...windows, deviceMemory: 4 },
  "Mac": mac,
  "iPad": { ...mac, maxTouchPoints: 5, hardwareConcurrency: 8 },
  "iPhone": { ...mac, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5, hardwareConcurrency: 6 },
  "Android phone": { userAgent: "Mozilla/5.0 (Linux; Android 14)", platform: "Linux armv8l", maxTouchPoints: 5, deviceMemory: 8, hardwareConcurrency: 8 },
};

test("a phone or tablet is spared threads, helpers and early downloads, and a touch laptop only helpers", () => {
  const rules = n => [handheld(n), limitedDevice(n), helperCount(10, n), loadsEarly(n), cutoutThreads(n), upscaleThreads(n), threadCount(true, n)];
  assert.deepEqual(Object.fromEntries(Object.entries(devices).map(([name, n]) => [name, rules(n)])), {
    "Windows laptop": [false, false, 2, true, 4, 4, 4],
    "Windows laptop with a touch screen": [false, true, 0, true, 4, 4, 4],
    "Windows laptop with 4 GB": [false, true, 0, true, 4, 4, 4],
    "Mac": [false, false, 2, true, 4, 4, 4],
    "iPad": [true, true, 0, false, 2, 1, 2],
    "iPhone": [true, true, 0, false, 2, 1, 2],
    "Android phone": [true, true, 0, false, 2, 1, 2],
  });
});

test("data saver, 2G and 3G count as slow, and a browser that does not tell does not", () => {
  for (const connection of [{ saveData: true }, { saveData: true, effectiveType: "4g" }, { effectiveType: "slow-2g" }, { effectiveType: "2g" }, { effectiveType: "3g" }]) {
    assert.equal(slowConnection(connection), true, JSON.stringify(connection));
    assert.equal(loadsEarly({ ...windows, connection }), false, JSON.stringify(connection));
  }
  for (const connection of [undefined, {}, { effectiveType: "4g", downlink: 1.65 }]) assert.equal(slowConnection(connection), false, JSON.stringify(connection));
});

test("Remove Background Music promises and applies the shorter limit on phones, tablets and touch screens, not in a narrow window or chat card", t => {
  const set = (name, value) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
  };
  const asks = (navigator, width, coarse) => {
    set("navigator", navigator);
    set("innerWidth", width);
    set("matchMedia", query => ({ matches: coarse && query === "(pointer: coarse)" }));
    return shortRecordings();
  };
  assert.equal(asks(mac, 1280, false), false);
  assert.equal(asks(mac, 500, false), false);
  assert.equal(asks(windows, 390, false), false);
  assert.equal(asks(devices["iPhone"], 390, true), true);
  assert.equal(asks(windows, 1280, true), true);
  assert.equal(asks(devices["iPad"], 1180, false), true);
  assert.equal(asks(devices["Android phone"], 844, false), true);
});
