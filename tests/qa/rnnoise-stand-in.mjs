import { readFileSync } from "node:fs";

// Clean Audio runs RNNoise only when its bytes match the size, 4 MiB block
// hashes and SHA-256 pinned for "rnnoise" in model-files.json. A stand-in
// module cannot match those pins, so the page treats this one module's bytes
// as the pinned file: the stand-in is padded to the pinned size, every host
// for it (the mirror's gzip and original copies, then jsDelivr) returns those
// bytes, and the digest of exactly those bytes, or of one of their blocks,
// reads as the pin. Every other download keeps its real check.
const manifest = JSON.parse(readFileSync(new URL("../../src/tools/model-files.json", import.meta.url), "utf8"));
const { npm, files } = manifest.rnnoise;
const [[name, file]] = Object.entries(files);
const object = "https://models.tooldrawer.app/v1/" + file.sha256 + ".bin";
// Every host Clean Audio may fetch RNNoise from, in the order it tries them.
export const RNNOISE_URLS = [object + ".gz", object, "https://cdn.jsdelivr.net/npm/" + npm + "/" + name];
const urls = RNNOISE_URLS;

export async function standInRnnoise(page, body) {
  await page.addInitScript(({ urls, file, body }) => {
    const BLOCK = 4 * 1024 * 1024;
    const head = new TextEncoder().encode(body + "\n//");
    if (head.length > file.bytes) throw new Error("RNNoise stand-in does not fit");
    // A trailing line comment of spaces pads the module to the pinned size.
    const padded = new Uint8Array(file.bytes).fill(32);
    padded.set(head);
    const raw = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
    const pins = file.parts.map((part, i) => [padded.subarray(i * BLOCK, (i + 1) * BLOCK), raw(part)]);
    pins.push([padded, new Uint8Array(file.sha256.match(/../g).map(x => parseInt(x, 16))).buffer]);
    const same = (a, b) => {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    };
    const fetch = window.fetch, subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
    window.fetch = (input, init) => urls.includes(String(input?.url ?? input))
      ? Promise.resolve(new Response(padded.slice(), { headers: { "content-type": "text/javascript" } }))
      : fetch(input, init);
    subtle.digest = async (algorithm, data) => {
      const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
      if (algorithm === "SHA-256" && bytes[0] === head[0] && bytes[1] === head[1])
        for (const [block, pin] of pins) if (same(bytes, block)) return pin.slice(0);
      return digest(algorithm, data);
    };
  }, { urls, file, body });
  // A host that refuses blob: modules imports the URL that served the bytes.
  const padded = Buffer.alloc(file.bytes, 32);
  padded.write(body + "\n//");
  for (const url of urls) {
    await page.route(url, route => route.fulfill({
      contentType: "text/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: padded,
    }));
  }
}
