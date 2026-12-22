import { reportError, setBackend } from "../ui/metrics.js";
import { VERSION } from "../version.js";

// A sandbox can expose the WebAssembly API but reject compilation.
let wasm;
export function canCompile() {
  if (wasm === undefined) {
    try {
      new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
      wasm = true;
    } catch (error) {
      wasm = false;
      // Local models cannot run here, so tools fall back to plain JavaScript.
      // Reported once per page with a fixed code; the check runs only once.
      try {
        reportError("model_session", error ?? { name: "CompileError", message: "WebAssembly blocked", code: "wasm_compile" }, { backend: "javascript" });
        setBackend("javascript");
      } catch {}
    }
  }
  return wasm;
}

// Whether a tool may start loading its model when someone presses Choose,
// while they look for their file. This can download it, so it is for computers
// on an ordinary connection. A phone may be on cellular data, which few
// browsers reveal, and has less memory to spare behind a file picker. Tablets
// can ask for desktop pages, as a Mac or as Linux with a touch screen.
export function loadsEarly(n = navigator) {
  const c = n.connection;
  return !(c?.saveData || c?.type === "cellular" || (c?.effectiveType && c.effectiveType !== "4g") ||
    /Android|iPhone|iPad|iPod/.test(n.userAgent) ||
    (n.maxTouchPoints > 1 && (n.platform === "MacIntel" || /X11; Linux/.test(n.userAgent))));
}

let failure;
export function recordBlock(tool, code) {
  failure = { tool, code };
}

export function diagnostics(connected, canShare) {
  let storage = false;
  try { storage = !!self.caches; } catch { /* Restricted storage. */ }
  const no = "unavailable";
  return "ToolDrawer " + VERSION +
    "\nView: " + (connected ? "MCP" : self === top ? "browser" : "embedded") +
    "\nWebAssembly: " + (canCompile() ? "available" : "blocked") +
    "\nCache API: " + (storage ? "present" : no) +
    "\nSend to chat: " + (canShare ? "supported" : no) +
    "\nLast issue: " + (failure ? failure.tool + " / " + failure.code : "none reported");
}
