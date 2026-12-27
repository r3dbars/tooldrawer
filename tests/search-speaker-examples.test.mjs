import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker/index.js";
import {
  attachTranscript, formatSpeakersSrt, formatSpeakersTxt, formatSpeakersVtt, parseTranscript,
} from "../src/tools/identify-speakers/core.js";

async function guide(path) {
  const response = await worker.fetch(new Request("https://example.com/" + path + ".md"), {});
  assert.equal(response.status, 200);
  return response.text();
}

test("the subtitle example produces the published speaker timeline and labeled transcript", async () => {
  const subtitles = await guide("local-subtitles");
  const timeline = await guide("who-is-speaking");
  const transcript = await guide("identify-speakers-in-audio");
  for (const source of [subtitles, timeline]) {
    assert.ok(source.includes("](https://example.com/identify-speakers-in-audio)"));
  }
  assert.ok(transcript.includes("](https://example.com/local-subtitles)"));

  const srt = subtitles.match(/```\n(1\n[\s\S]*?)\n```/)?.[1];
  assert.ok(srt, "expected a copyable SRT example");
  const segments = parseTranscript(srt, "clip.srt");
  const recording = {
    speakers: [{ id: "a", label: "Host" }, { id: "b", label: "Guest" }],
    turns: [
      { speakerId: "a", speaker: "Host", start: 0.27, end: 2.35 },
      { speakerId: "b", speaker: "Guest", start: 3.03, end: 4.49 },
    ],
  };
  assert.ok(timeline.includes("```\n" + formatSpeakersTxt(recording) + "```"));
  const labeled = attachTranscript(recording, segments);
  assert.ok(transcript.includes("```\n" + formatSpeakersTxt(labeled) + "```"));
  assert.ok(formatSpeakersSrt(labeled).includes("Guest: Bring the blue ticket."));
  assert.ok(formatSpeakersVtt(labeled).includes("<v Guest>Bring the blue ticket."));
});
