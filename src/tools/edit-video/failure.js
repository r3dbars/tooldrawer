// Turns whatever stopped the analysis into words a person can act on, plus the
// fixed fields our reports understand (see src/telemetry/vocab.js). `detail` is
// for the browser console only.
// `models` and `work` name what this worker loads and does.
const wordsFor = (models, work) => ({
  model_fetch: [`Could not download ${models}. Check your connection and try again.`, "fetch_failed"],
  model_session: [`Could not start ${models}. Reload the page and try again.`, "session_failed"],
  model_infer: [`Could not finish ${work}. Try again.`, "inference_failed"],
});
const BLOCKED = /content security policy|wasm-unsafe-eval|webassembly.*(?:disallowed|blocked|disabled)/i;
const MEMORY = /out of memory|\boom\b|bad_alloc|allocat\w* (?:failed|failure)|failed to allocate|memory access out of bounds/i;

export function describeFailure(error, models = "the speech model", work = "checking the sound") {
  const words = wordsFor(models, work), detail = String(error?.message ?? error).slice(0, 300);
  const stage = Object.hasOwn(words, error?.stage ?? "") ? error.stage : "model_infer";
  let name = typeof error?.name === "string" ? error.name : "Error";
  let [message, code] = words[stage];
  if (typeof error?.code === "string") code = error.code;
  if (error?.plain) message = error.message;
  else if (BLOCKED.test(detail)) {
    // The panel recognizes this name and offers to open the site instead.
    name = "CompileError";
    code = "wasm_unsupported";
  } else if (code === "quota_exceeded") {
    message = `There is not enough free space for ${models}. Free some space and try again.`;
  } else if (MEMORY.test(detail)) {
    message = "This device ran out of memory. Close other tabs or try a shorter video.";
    code = "out_of_memory";
  }
  return { name, message, stage, code, detail, ...(typeof error?.model === "string" && { model: error.model }), ...(Number.isInteger(error?.status) && { status: error.status }) };
}
