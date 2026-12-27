// The private preview with the smaller models starts on the 4.04 GB one.
const size = typeof __FLUX_COMPACT__ !== "undefined" && __FLUX_COMPACT__ ? "4.04 GB" : "16 GB";
export const imageGenerator = {
  id: "generate-image", name: "Image Generator", path: "/generate-image", category: "Images",
  model: "FLUX.2 [klein] 4B", size, tagline: "Describe a scene to create a picture on this device.",
};
