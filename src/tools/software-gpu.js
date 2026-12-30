// Apart from device.js, which is on every page, because only a check of the graphics card needs it.
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|\bwarp\b|basic render|software/i;
/** A graphics card imitated by the processor is far slower than the processor itself. */
export function softwareGpu(adapter) {
  const info = adapter?.info ?? adapter?.adapterInfo;
  return !!(adapter?.isFallbackAdapter || info?.isFallbackAdapter)
    || SOFTWARE.test([info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(" "))
    // Windows' own stand-in may give nothing but its maker. Microsoft makes no real card.
    || /^microsoft$/i.test(info?.vendor ?? "");
}
