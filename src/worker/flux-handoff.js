import { imageGenerator } from "../tools/image-generator-meta.js";

// Match whole discovery phrases only. A filename, prompt or multi-step job
// must never turn into a link or displace another tool's search result.
const imageRequest = /^(?:image generator|image generation|text to image|(?:generate|create|make) (?:an? )?(?:image|picture|illustration|photo)s?(?: from (?:text|a prompt))?)$/i;

export function imageBetaNote(query, origin, audit) {
  if (query.length > 100 || !imageRequest.test(query.trim().replace(/[-_\s]+/g, " "))) return;
  const link = origin + imageGenerator.path + (audit ? "?td_probe=audit" : "");
  return `ToolDrawer can't generate images in chat. Nothing has run. Share the free desktop beta link and ask the user to enter the prompt in their browser. Generation runs locally and needs WebGPU, substantial GPU memory and about ${imageGenerator.size} of browser storage. Check the image and save the PNG. ${link}`;
}
