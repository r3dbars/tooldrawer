import test from "node:test";
import assert from "node:assert/strict";
import { App } from "../src/ui/panel-app.js";

// A frame whose parent records what the panel posts and to which origin.
function frame() {
  const listeners = new Set(), sent = [];
  const parent = { postMessage: (message, target) => sent.push([message.method ?? message.id, target]) };
  const win = {
    parent,
    addEventListener: (type, fn) => type === "message" && listeners.add(fn),
    removeEventListener: (type, fn) => type === "message" && listeners.delete(fn),
  };
  const deliver = (data, origin, source = parent) => { for (const fn of [...listeners]) fn({ source, origin, data }); };
  return { win, sent, deliver };
}

async function withFrame(fn) {
  const env = frame(), saved = globalThis.window;
  globalThis.window = env.win;
  try { await fn(env); } finally { globalThis.window = saved; }
}

const initReply = { jsonrpc: "2.0", id: 0, result: { hostInfo: { name: "Demo" }, hostContext: {} } };

test("panel App pins the host origin from the initialize reply", () => withFrame(async env => {
  const app = new App({ name: "demo", version: "1" }, {}, { autoResize: false });
  const inputs = [];
  app.ontoolinput = params => inputs.push(params.arguments.n);
  const connecting = app.connect();
  env.deliver(initReply, "https://other.example", {});
  env.deliver(initReply, "https://site.example");
  await connecting;
  env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { n: 1 } } }, "https://evil.example");
  env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { n: 2 } } }, "https://site.example");
  env.deliver({ jsonrpc: "2.0", id: 5, method: "ping" }, "https://evil.example");
  env.deliver({ jsonrpc: "2.0", id: 6, method: "ping" }, "https://site.example");
  assert.deepEqual(inputs, [2]);
  assert.deepEqual(env.sent, [
    ["ui/initialize", "*"],
    ["ui/notifications/initialized", "https://site.example"],
    [6, "https://site.example"],
  ]);
  app.close();
}));

test("panel App keeps * for an opaque host origin but still pins it", () => withFrame(async env => {
  const app = new App({ name: "demo", version: "1" }, {}, { autoResize: false });
  const inputs = [];
  app.ontoolinput = params => inputs.push(params.arguments.n);
  const connecting = app.connect();
  env.deliver(initReply, "null");
  await connecting;
  env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { n: 1 } } }, "https://evil.example");
  env.deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { n: 2 } } }, "null");
  assert.deepEqual(inputs, [2]);
  assert.deepEqual(env.sent, [["ui/initialize", "*"], ["ui/notifications/initialized", "*"]]);
  app.close();
}));
