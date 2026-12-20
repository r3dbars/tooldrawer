// Dumpling: the Face Landmarker it reads a selfie with, and the expression its drawing copies.
// Pure and DOM free, so the panel (sticker.js) and the quality benchmark share it.
export const LANDMARKER = {
  runtime: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/",
  model: "https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/resolve/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/face_landmarker.task",
  sha256: "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
  bytes: 3758596,
  options: { outputFaceBlendshapes: true, numFaces: 1 },
};
// Frames are read at most this many pixels on the longer side.
export const FACE_SIDE = 640;
// The canvas size a w by h frame is read at.
export function faceSize(w, h) {
  const scale = Math.min(1, FACE_SIDE / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Blendshape scores by name, from one detected face's categories.
export const blendshapes = (categories) => Object.fromEntries(categories.map((s) => [s.categoryName, s.score]));

// What the drawing shows: smile and jaw from 0 to 1, and each drawn eye's blink, left eye first
// (the drawing mirrors the selfie). An eye over 0.5 is drawn closed.
export function expression(s) {
  return {
    smile: (s.mouthSmileLeft + s.mouthSmileRight) / 2 || 0,
    jaw: s.jawOpen || 0,
    blink: [s.eyeBlinkRight || 0, s.eyeBlinkLeft || 0],
  };
}
export const EYE_CLOSED = 0.5;
