// Control IDs for the photos area. Fixed developer labels only, each "photos.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Emitted by src/tools/photos.js (Image Upscaler).
export default [
  "photos.upscale_detail",
  "photos.upscale_export_width",
  "photos.upscale_save_png", // Save, whether it writes a PNG or a JPG.
  "photos.upscale_show_enhanced",
  "photos.upscale_show_original",
  "photos.upscale_zoom",
];
