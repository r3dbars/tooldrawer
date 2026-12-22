// Answers for the Edit Video speech worker without downloading a model. The
// words are made up and roughly fit the built-in sample, so the editor, the
// preview and the export can be checked quickly. It says nothing about speech quality.
const PIECES = [
  { text: "Quick", start: 0.1, end: 0.5 }, { text: "update", start: 0.5, end: 1 },
  { text: "um", start: 3.6, end: 4 }, { text: "tomorrow", start: 4.3, end: 5 },
];

export function standInSpeech(target) {
  return target.route(/\/edit-video-runtime\/worker\.js/, route => route.fulfill({
    contentType: "text/javascript",
    headers: { "access-control-allow-origin": "*" },
    body: `self.onmessage = () => self.postMessage({ result: { pieces: ${JSON.stringify(PIECES)}, held: 0 } });`,
  }));
}
