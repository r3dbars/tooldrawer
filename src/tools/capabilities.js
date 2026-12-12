// A sandbox can expose the WebAssembly API but reject compilation.
let wasm;
export function canCompile() {
  if (wasm === undefined) {
    try {
      new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
      wasm = true;
    } catch { wasm = false; }
  }
  return wasm;
}

let failure;
export function recordBlock(tool, code) {
  failure = { tool, code };
}

export function diagnostics(connected, canShare) {
  let storage = false;
  try { storage = !!self.caches; } catch { /* Restricted storage. */ }
  return [
    "ToolDrawer 0.4.0",
    "View: " + (connected ? "MCP" : self === top ? "browser" : "embedded"),
    "WebAssembly: " + (canCompile() ? "available" : "blocked"),
    "Cache API: " + (storage ? "present" : "unavailable"),
    "Send to chat: " + (canShare ? "supported" : "unavailable"),
    "Last issue: " + (failure ? failure.tool + " / " + failure.code : "none reported"),
  ].join("\n");
}
