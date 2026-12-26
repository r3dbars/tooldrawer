// Private preview only (npm run dev:flux:q4). One pinned four-bit package of
// the same FLUX.2 [klein] 4B revision. The page and the preview server share
// these values, so the browser copy and its removal always name one package.
const pin = "94178bcb1504f9e99f14e9f38e339ecc47178e24ab21ea093dbee9ba448c185e";
export const fluxQ4 = Object.freeze({
  pin, bytes: 4042551812, size: "4.04 GB",
  engine: "/flux/q4/engine.js",
  directory: "klein-q4-" + pin.slice(0, 16),
});
