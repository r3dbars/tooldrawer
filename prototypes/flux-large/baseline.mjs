// Node-only fixtures from e7825e70f3e629671167d6a1fad85f36724d4719:public/flux.
// Check the original bytes before passing worker source to the VM.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

function baseline(name, sha256) {
  const url = new URL("./e7825e70/" + name + ".br", import.meta.url);
  const bytes = brotliDecompressSync(readFileSync(url));
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw Error("Unexpected FLUX baseline bytes for " + name);
  return bytes.toString("utf8");
}

export const engine = baseline(
  "engine.js",
  "937bd1d27856f6c130a212a0e145f598d6c2956051589a1641a7e2182b366809",
);
export const meta = JSON.parse(
  baseline(
    "shapes.json",
    "f0eb849f8e4840bc31f3cc94f96de2b1c08d6af508c10913c07131aee3c89254",
  ),
);
