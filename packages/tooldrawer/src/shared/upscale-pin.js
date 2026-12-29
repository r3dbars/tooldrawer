import models from "./upscale-model.json" with { type: "json" };

// The pinned Real-ESRGAN file, apart from the code that runs it, so a page that
// only names or removes the saved model does not load the upscaler.
const pin = models["realesr-general-x4v3-onnx"];
const file = "realesr-general-x4v3.onnx";
const { bytes, sha256 } = pin.files[file];
export const webUpscaler = {
  repo: pin.repo,
  url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${file}`,
  // The copy on our server. Its gzip twin has .gz added.
  object: `https://models.tooldrawer.app/v1/${sha256}.bin`,
  bytes,
  integrity: "sha256-" + btoa(String.fromCharCode(...sha256.match(/../g).map(hex => parseInt(hex, 16)))),
  runtimeBytes: 11905541,
};
