// Samples use the same file-processing path as user selections.
import { png } from "./local-vision.js";
import { assetBase } from "./asset-base.js";
export { assetBase };
const story =
  "A red kite flew across the sky. I could hear the ocean. From the top of the dunes, the boats looked like paper folded into the blue.";
// Only the five built-in document samples share encoded bytes. Each run gets a fresh File.
const documentImages = new Map();
async function imageFile(name, content) {
  const key = JSON.stringify(content);
  let blob = documentImages.get(key);
  if (!blob) {
    blob = await renderDocument(content);
    if (blob.size <= 128 * 1024 && documentImages.size < 5) documentImages.set(key, blob);
  }
  return new File([blob], name + ".png", { type: "image/png" });
}
async function renderDocument(content) {
  const canvas = document.createElement("canvas");
  canvas.width = 1000;
  canvas.height = 620;
  const g = canvas.getContext("2d");
  if (!g) {
    canvas.width = canvas.height = 0;
    throw Object.assign(new Error("Could not allocate image memory. Try again."), { code: "out_of_memory" });
  }
  g.fillStyle = "#fcf9ef";
  g.fillRect(0, 0, 1000, 620);
  g.fillStyle = "#191817";
  g.font = "bold 50px Arial";
  g.fillText(content[0], 56, 94);
  g.fillStyle = "#f2542d";
  g.fillRect(56, 131, 120, 6);
  g.fillStyle = "#191817";
  g.font = "36px monospace";
  content.slice(1).forEach((text, i) => g.fillText(text, 56, 220 + i * 76));
  return png(canvas, true);
}
// Keep the HTTP status on the error so a failed sample is classified (http_404, http_5xx).
const unavailable = (res) => Object.assign(new Error("Sample unavailable. Choose a file instead."), { status: res.status });
export async function examples(id, ctx) {
  if (id === "split-song") {
    const res = await fetch(assetBase + "/examples/amazing-grace-jazz.mp3", { signal: ctx.signal });
    if (!res.ok) throw unavailable(res);
    const blob = await res.blob();
    return [new File([blob], "Amazing-Grace-Jazz.mp3", { type: blob.type || "audio/mpeg" })];
  }
  if (id === "depth-pop") {
    const res = await fetch(assetBase + "/examples/depth/dog.webp", { signal: ctx.signal });
    if (!res.ok) throw unavailable(res);
    const blob = await res.blob();
    return [new File([blob], "Forest-dog.webp", { type: blob.type || "image/webp" })];
  }
  if (id === "audiobook") return [new File([story], "The dunes.txt", { type: "text/plain" })];
  if (id === "redact")
    return [
      await imageFile("Reservation", [
        "Table for two",
        "Friday at 7 pm",
        "Name: Riley Brooks",
        "riley@example.com",
        "312-555-0144",
        "Window seat requested",
      ]),
    ];
  if (id === "extract")
    return [
      await imageFile("Recipe", [
        "Lemon dressing",
        "3 tbsp olive oil",
        "1 tbsp lemon juice",
        "1 tsp Dijon mustard",
        "A pinch of sea salt",
        "Whisk until smooth.",
      ]),
    ];
  if (id === "spreadsheet") {
    if (ctx.mode === "table")
      return [
        await imageFile("Inventory", [
          "Inventory",
          "Item          Units        Price",
          "Pens          12           3.50",
          "Paper         24           8.25",
        ]),
      ];
    return Promise.all(
      ["River Market", "Lake Books"].map((name, i) =>
        imageFile(name, [
          name,
          "12/11/2026",
          "Invoice " + (101 + i),
          i ? "Total $18.50" : "Total $32.95",
          "Thank you",
        ]),
      ),
    );
  }
  // A standalone page opened with #example swaps in fixed showcase files.
  const showcase = typeof __SITE_BUILD__ !== "undefined" && ctx.tool?.id === id && !assetBase && globalThis.location?.hash === "#example" &&
    { "clean-audio": "original.mp3", cutout: "daisy.png", upscale: "butterfly.png" }[id];
  if (showcase) {
    const res = await fetch("/examples/" + showcase, { signal: ctx.signal });
    if (!res.ok) throw unavailable(res);
    const blob = await res.blob();
    return [new File([blob], showcase, { type: blob.type })];
  }
  const thumbnail = id === "upscale";
  if (thumbnail) id = "cutout";
  if (id === "attention" || id === "grab" || id === "trace" || id === "erase") id = "cutout";
  const path =
    id === "charts" ? "examples/report.pdf" : id === "whiteboard" ? "examples/board.webp" :
    id === "cutout" ? "art/drawer.webp" : id === "clean-audio" ? "examples/street.m4a" : "examples/story.mp4";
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
    blob = await png(canvas, true);
  }
  return [new File([blob], id === "cutout" ? "Drawer.png" : path.split("/").pop(), { type: blob.type })];
}
