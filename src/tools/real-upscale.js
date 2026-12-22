import models from "./upscale-model.json" with { type: "json" };

// Origin-only web model. The CLI and embedded panels still use ESPCN.
const pin = models["realesr-general-x4v3-onnx"];
const file = "realesr-general-x4v3.onnx";
const { bytes, sha256 } = pin.files[file];
export const webUpscaler = {
  repo: pin.repo,
  url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${file}`,
  bytes,
  integrity: "sha256-" + btoa(String.fromCharCode(...sha256.match(/../g).map(hex => parseInt(hex, 16)))),
  runtimeBytes: 11905541,
};

// RGB NCHW, 34 convolution layers. Keep real context across internal tile edges.
export async function realUpscale({ width, height, rgb }, ort, session, progress) {
  const out = new Uint8ClampedArray(width * height * 48);
  const step = 256, halo = 34;
  let done = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      progress(++done, Math.ceil(width / step) * Math.ceil(height / step));
      const left = Math.max(0, x - halo), top = Math.max(0, y - halo);
      const w = Math.min(width, x + step + halo) - left;
      const h = Math.min(height, y + step + halo) - top;
      const n = w * h, input = new Float32Array(n * 3);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const src = ((top + j) * width + left + i) * 4;
        for (let c = 0; c < 3; c++) input[c*n+j*w+i] = rgb[src+c]/255;
      }
      const outputs = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32",input,[1,3,h,w]) });
      const data = outputs[session.outputNames[0]].data;
      if (data.length !== 48*n) throw Error("Unexpected image dimensions.");
      for (let j = 0; j < 4*Math.min(step,height-y); j++) {
        let dst = ((4*y+j)*4*width+4*x)*3;
        let src = (4*(y-top)+j)*4*w+4*(x-left);
        for (let i = 0; i < 4*Math.min(step,width-x); i++,src++)
          for (let c = 0; c < 3; c++) out[dst++] = data[src+c*16*n]*255;
      }
    }
  }
  return out;
}
