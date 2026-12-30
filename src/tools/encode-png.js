// A file of its own, so a tool page only downloads it with a photo.

// Encode a canvas in a worker, to the same bytes as its own toBlob. In Safari toBlob holds
// the page: a third of a second for a 12 megapixel photo on a laptop, longer on a phone. Resolves
// to null where a worker cannot do it (an older browser, a strict chat host), so use toBlob then.
// Chrome and Firefox copy the picture at once and encode it off the page, so theirs is better:
// a GPU restart cannot reach the copy, and it left the worker without an answer.
export async function encodePng(canvas, type = "image/png", quality) {
  if (/Chrom(e|ium)\/|Firefox\//.test(navigator.userAgent)) return null;
  let worker, timer;
  try {
    const image = await createImageBitmap(canvas);
    const source = URL.createObjectURL(new Blob([`onmessage = async ({ data: { image: data, type, quality } }) => {
      const canvas = new OffscreenCanvas(data.width, data.height);
      try {
        canvas.getContext("bitmaprenderer").transferFromImageBitmap(data);
        postMessage(await canvas.convertToBlob({ type, quality }));
      } catch { postMessage(null); }
      finally { canvas.width = 0; canvas.height = 0; }
    }`], { type: "text/javascript" }));
    try { worker = new Worker(source); } finally { URL.revokeObjectURL(source); }
    const blob = await new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => { event.preventDefault?.(); resolve(null); };
      timer = setTimeout(resolve, 10000, null);
      worker.postMessage({ image, type, quality }, [image]);
    });
    return blob instanceof Blob && blob.size ? blob : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
