// Browser side of the Reframe Video task (made-up talks and scores in reframe-video-refs.mjs). It
// runs the app's own planner on boxes and speaker scores drawn from a seed. It loads no model:
// tests/reframe-video-vision.test.mjs and the browser QA cover the finders and the saved video.
import { planVideo, cameraAt } from "/reframe-video/planner.js";
import { makeTalk, framingScores } from "./reframe-video-refs.mjs";

export async function reframeVideoCases() {
  const { cases } = await (await fetch("/references/reframe-video.json")).json();
  return cases.map((test) => {
    const { analysis, truth } = makeTalk(test);
    // As text, so every run plans a new analysis: the planner keeps its work for one it has seen.
    return { name: test.name, seed: test.seed, input: JSON.stringify(analysis), reference: truth };
  });
}
export const reframeVideoAdapter = () => (input) => planVideo(JSON.parse(input));
export const reframeVideoScore = (truth, plan) => framingScores(truth, plan, cameraAt);
