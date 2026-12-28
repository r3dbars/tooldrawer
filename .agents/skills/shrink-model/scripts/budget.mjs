#!/usr/bin/env node
// What a model costs a person on a phone and on a computer. The size limits are the ones in
// discover-models: 80 MiB leaves an iPhone page room to work, 350 MiB is a laptop's limit.
//
//   node budget.mjs --bytes 45000000 --wire 31000000 [--loaded 180000000] [--layers 90000000]
//
// --bytes is the unpacked file, --wire the compressed download, --loaded the weights in
// memory (8-bit files unpack to the full size), --layers the peak from graph.py inspect. An estimate only. A physical phone decides.
import { isMain, readArgs, refuse } from "../../../../scripts/args.mjs";

export const MIB = 1024 ** 2;
export const PHONE_FILE = 80 * MIB, COMPUTER_FILE = 350 * MIB;
export const PHONE_MEMORY = 600 * MIB; // where iOS starts to end a Safari page
export const ASSET = 25 * MIB;         // one static file on the website
const PHONE_BYTES_PER_SECOND = 20e6 / 8; // an ordinary phone connection, 20 megabits

export function budget({ bytes, wire = bytes, loaded = bytes, layers = 0 }) {
  // While it loads, the page holds the file and the runtime holds its own unpacked copy.
  const memory = bytes + loaded + layers;
  const phone = bytes <= PHONE_FILE && memory <= PHONE_MEMORY;
  return { phone: phone ? "try it on a real phone" : "too big for a phone", computer: bytes <= COMPUTER_FILE ? "fits" : "too big for a page",
    loadMemoryBytes: Math.round(memory), phoneDownloadSeconds: Math.round(wire / PHONE_BYTES_PER_SECOND), needsMirror: bytes > ASSET };
}

if (isMain(import.meta)) {
  const flag = { type: "string" }, o = readArgs(null, import.meta, { bytes: flag, wire: flag, loaded: flag, layers: flag });
  if (!Number(o.bytes)) refuse("Name --bytes.", import.meta);
  console.log(JSON.stringify(budget({ bytes: Number(o.bytes), wire: Number(o.wire ?? o.bytes), loaded: Number(o.loaded ?? o.bytes), layers: Number(o.layers ?? 0) }), null, 2));
}
