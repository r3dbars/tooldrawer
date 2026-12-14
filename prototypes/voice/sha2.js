// Private HTTP previews lack Web Crypto. Avoid hashing large weights in JS.
import { createSHA256 } from "hash-wasm";
const instance=createSHA256();
export async function sha256(bytes) {
  return (await instance).init().update(bytes).digest("binary");
}
