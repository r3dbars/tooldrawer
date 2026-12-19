import { readFileSync } from "node:fs";

// Clean Audio runs RNNoise only when its bytes match the SHA-256 pinned in
// sound.js. A stand-in module cannot match that pin, so the page treats this
// one module's bytes as the pinned file: fetch returns the stand-in without
// the integrity option and the digest of exactly those bytes reads as the pin.
// Every other download keeps its real check.
const sound = readFileSync(new URL("../../src/tools/sound.js", import.meta.url), "utf8");
const [, url, sha256] = sound.match(
  /const url = "(https:\/\/cdn\.jsdelivr\.net\/npm\/@shiguredo\/rnnoise-wasm@[^"]+)";[\s\S]*?verifiedImport\(url, "([0-9a-f]{64})"\)/,
);
const pattern = /^https:\/\/cdn\.jsdelivr\.net\/npm\/@shiguredo\/rnnoise-wasm@[^/]+\/dist\/rnnoise\.js$/;

export async function standInRnnoise(page, body) {
  await page.addInitScript(({ url, sha256, body }) => {
    const fetch = window.fetch, subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
    const pin = new Uint8Array(sha256.match(/../g).map(x => parseInt(x, 16))).buffer;
    window.fetch = (input, init) => String(input?.url ?? input) === url
      ? Promise.resolve(new Response(body, { headers: { "content-type": "text/javascript" } }))
      : fetch(input, init);
    subtle.digest = async (algorithm, data) => {
      const bytes = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
      return algorithm === "SHA-256" && new TextDecoder().decode(bytes) === body ? pin.slice(0) : digest(algorithm, data);
    };
  }, { url, sha256, body });
  // A host that refuses blob: modules imports the pinned URL itself.
  await page.route(pattern, route => route.fulfill({
    contentType: "text/javascript",
    headers: { "access-control-allow-origin": "*" },
    body,
  }));
}
