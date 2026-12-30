// What a model needs from the device, for device-check.js. One entry per model.
//
// The numbers come from data/model-requirements.json, through model-needs.generated.js:
// key         names the entry, and the "Try anyway" this device remembers
// tool        the tool id its reports carry
// downloadMB  first download
// peakMB      most memory while it runs, MEASURED in a browser. Only this can turn someone away
// estimatedPeakMB  the same as an estimate. It can warn, and no more
// phone       "try" when the table expects a phone with 8 GB to manage it
// gpu         true when it cannot run without WebGPU
// f16         true when its shaders need 16-bit floats
// smaller     the entries to offer when this one is too much, best first
//
// The rest is about this website, and is written here:
// name        what "Use …" calls it when it is the smaller one
// bindingMB   largest single piece it gives the graphics card, in MiB
// gpuMB       graphics memory it holds at once, in MiB. Turns on the quick probe
// threads     fewer processor threads than this is slow
// computer    true when it must not run on a phone or tablet
// mustStore   true when it cannot run without saving the model first
// bucket      where its files are kept, to see if they are here already
// repo        its part of a bucket that holds other models too
// sampleReady true when its sample comes with the model's answer, so it opens without the model
// runsHere    returns false when this browser lacks something else, with `elsewhere`
//             as the words that say where it does work
import { compactBucket, modelBucket, videoBucket } from "./model-storage.js";
import { canEditVideo } from "./edit-video/support.js";
import { TABLE_NEEDS } from "./model-needs.generated.js";

const HERE = {
  "edit-video": {
    threads: 4,
    sampleReady: true,
    bucket: videoBucket,
    runsHere: () => canEditVideo(),
    elsewhere: "This browser can't edit video. Chrome on a computer can, for free.",
  },
  kokoro: { bucket: modelBucket, repo: "onnx-community/Kokoro-82M-v1.0-ONNX" },
  kitten08: { name: "a smaller voice, Luna", bucket: compactBucket, repo: "KittenML/kitten-tts-nano-0.8-int8" },
  kitten: { name: "a smaller voice, Rosie", bucket: compactBucket, repo: "KittenML/kitten-tts-nano-0.2" },
  phonon: { bucket: compactBucket, repo: "gradium/phonon-31m-en" },
};

const entry = key => ({ ...TABLE_NEEDS[key], ...HERE[key],
  smaller: TABLE_NEEDS[key].smaller?.filter(other => HERE[other]).map(entry) });
export const MODEL_NEEDS = Object.fromEntries(Object.keys(HERE).map(key => [key, entry(key)]));
