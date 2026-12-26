// Samples use the same file-processing path as user selections.
import { pngAndRelease } from "./local-vision.js";
import { assetBase } from "./asset-base.js";
import { exampleLanding } from "../search-paths.js";
export { assetBase };

// Keep the HTTP status on the error so a failed sample is classified (http_404, http_5xx).
const unavailable = (res) => Object.assign(new Error("Sample unavailable. Choose a file instead."), { status: res.status });

export async function examples(id, ctx) {
  if (id === "add-captions") return [await (await import("./edit-video/sample.js")).sampleVideo(ctx, true)];
  if (id === "edit-video") return [await (await import("./edit-video/sample.js")).sampleVideo(ctx)];
  if (id === "reframe-video") return [await (await import("./reframe-video/sample.js")).reframeSampleVideo(ctx)];
  if (id === "find-moments") return [await (await import("./find-moments/sample.js")).findMomentsSample(ctx)];
  if (id === "identify-speakers") return [await (await import("./identify-speakers/sample.js")).identifySpeakersSample(ctx)];
  if (id === "remove-music") return [await (await import("./remove-music/sample.js")).removeMusicSample(ctx)];
  // Keep dedicated homepage demos tied to the image the visitor saw there,
  // including on task pages that already mount the tool.
  const site = typeof __SITE_BUILD__ !== "undefined" && ctx.tool?.id === id && !assetBase;
  const showcase = site && (exampleLanding()
    ? { "clean-audio": "original.mp3", cutout: "daisy.png", upscale: "butterfly.png" }[id]
    : id === "upscale" && "macaw.webp");
  if (showcase) {
    const res = await fetch("/examples/" + showcase, { signal: ctx.signal });
    if (!res.ok) throw unavailable(res);
    const blob = await res.blob();
    return [new File([blob], showcase, { type: blob.type })];
  }
  const thumbnail = id === "upscale";
  if (thumbnail) id = "cutout";
  const path = id === "cutout" ? "art/drawer.webp" : "examples/street.m4a";
  const res = await fetch(assetBase + "/" + path, { signal: ctx.signal });
  if (!res.ok) throw unavailable(res);
  let blob = await res.blob();
  if (id === "cutout") {
    let pic;
    if (typeof createImageBitmap === "function") {
      try {
        pic = await createImageBitmap(blob);
      } catch {}
    }
    if (!pic) {
      const img = document.createElement("img");
      const url = URL.createObjectURL(blob);
      try {
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error("Sample unavailable. Choose a file instead."));
          img.src = url;
        });
        pic = img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    const canvas = document.createElement("canvas");
    try {
      const w = pic.naturalWidth ?? pic.width, h = pic.naturalHeight ?? pic.height;
      if (!(w > 0 && h > 0)) throw new Error("Sample unavailable. Choose a file instead.");
      canvas.width = thumbnail ? 256 : w;
      canvas.height = Math.max(1, Math.round(h * canvas.width / w));
      const g = canvas.getContext("2d");
      if (!g) throw Object.assign(new Error("Could not allocate image memory. Try again."), { code: "out_of_memory" });
      g.fillStyle = "#c8dce7";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(pic, 0, 0, canvas.width, canvas.height);
    } catch (err) {
      canvas.width = canvas.height = 0;
      throw err;
    } finally {
      pic.close?.();
    }
    blob = await pngAndRelease(canvas);
  }
  return [new File([blob], id === "cutout" ? "Drawer.png" : path.split("/").pop(), { type: blob.type })];
}
