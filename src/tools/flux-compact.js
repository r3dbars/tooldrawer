// Private preview only (npm run dev:flux:compact). Pinned four-bit and
// eight-bit packages of the same FLUX.2 [klein] 4B revision. The page and the
// preview server share these values, so each browser copy and its removal
// always name one package.
function pack(id, bits, bytes, size, room, pin) {
  return Object.freeze({
    id, bits, bytes, size, room, pin,
    engine: "/flux/" + id + "/engine.js",
    directory: "klein-" + id + "-" + pin.slice(0, 16),
  });
}
export const fluxCompact = Object.freeze({
  q4: pack("q4", 4, 4042551812, "4.04 GB", "4.5 GB",
    "94178bcb1504f9e99f14e9f38e339ecc47178e24ab21ea093dbee9ba448c185e"),
  q8: pack("q8", 8, 7537291780, "7.54 GB", "8.3 GB",
    "20ad605e081d29d2f437f64b82c7b850418c2fe892fd2a43a8a606a571070623"),
});
