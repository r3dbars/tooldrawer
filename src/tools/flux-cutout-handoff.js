// The generator writes canvas PNGs. Check the signature, dimensions and final
// chunk without decoding a second bitmap. Background Remover owns decoding.
async function generatedPng(blob) {
  if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size < 57) return false;
  const head = new DataView(await blob.slice(0, 24).arrayBuffer());
  const tail = new DataView(await blob.slice(-12).arrayBuffer());
  return head.getUint32(0) === 0x89504e47 && head.getUint32(4) === 0x0d0a1a0a &&
    head.getUint32(8) === 13 && head.getUint32(12) === 0x49484452 &&
    head.getUint32(16) > 0 && head.getUint32(20) > 0 &&
    tail.getUint32(0) === 0 && tail.getUint32(4) === 0x49454e44 && tail.getUint32(8) === 0xae426082;
}

// current() returns the last finished Blob, or null while switching is unsafe.
// Recheck after reading so a new transfer or result wins over an earlier click.
export function cutoutHandoff(openLocal, current, onError) {
  let pending = false;
  return async () => {
    if (pending || typeof openLocal !== "function" || typeof File !== "function") return false;
    const png = current();
    if (!png) return false;
    pending = true;
    try {
      const valid = await generatedPng(png);
      if (current() !== png) return false;
      if (!valid) throw new Error("Invalid PNG");
      const file = new File([png], "tooldrawer-image.png", { type: "image/png" });
      // The shell records the handoff and loads the target asynchronously.
      if (await openLocal("cutout", file) === false) throw new Error("Handoff declined");
      return true;
    } catch {
      if (current() === png) onError?.();
      return false;
    } finally {
      pending = false;
    }
  };
}
