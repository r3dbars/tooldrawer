// Serve only in the private preview. Keep the engine, model lock, cache checks,
// reference encoder and noise distribution in one place.
export function variationWorker(source) {
  function replace(before, after) {
    const parts = source.split(before);
    if (parts.length !== 2) throw Error("Review variation worker against the current engine.");
    source = parts.join(after);
  }
  replace("self.onmessage = async ({ data }) => {", `self.onmessage = async ({ data }) => {
  if (data?.action !== "generate" || !(data.reference instanceof Blob) ||
      !data.reference.size || data.allowDownload !== false || !data.revision ||
      typeof data.prompt !== "string" || !data.prompt.trim() || data.prompt.length > 1200 ||
      !Number.isInteger(data.seed) || data.seed < 0 || data.seed > 0xffffffff)
    return postMessage({ error: "Invalid variation request." });`);
  replace("await generate(prompt, files, a, grid, limit, picture);",
    "await generate(prompt, files, a, grid, limit, picture, request.seed);");
  replace("async function generate(input, files, a, grid, limit, picture) {",
    "async function generate(input, files, a, grid, limit, picture, initialSeed) {");
  replace("let seed = crypto.getRandomValues(new Uint32Array(1))[0],", "let seed = initialSeed,");
  replace("postMessage({\n      blob,", "postMessage({\n      seed: initialSeed, blob,");
  // Report a missing cache before requesting a graphics adapter or decoding a picture.
  replace("  const a = await navigator.gpu?.requestAdapter({",
    "  if (stored < total) requireDownload();\n  const a = await navigator.gpu?.requestAdapter({");
  return source;
}
