// Short job words for the search box on our own pages. find_tool never reads them: in a chat
// "vertical" could mean anything, but a box that holds only these tools can take one word as the job.
// A phrase must be the whole search, so a longer request is still judged by the rules in intent.js.
import { withinOneEdit } from "./one-edit.js";

const words = {
  "reframe-video": "vertical|make vertical|make it vertical|vertical crop|upright|make upright|portrait video|9 16|9x16|tiktok|tik tok|reels|shorts",
  "edit-video": "um|uh|ums|uhs|umms|filler words|filler word|cut video|trim video|shorten video|stutter",
  "edit-video,clean-audio": "dead air",
  "clean-audio,edit-video": "remove silence|cut silence",
  "clean-audio": "bad audio",
  upscale: "blurry photo|blurry picture|blurry image|resize image|resize photo|resize picture",
  cutout: "logo|product photo|product picture",
  voice: "ai voice",
  transcribe: "type what i say|notes from meeting",
  "transcribe,identify-speakers": "interview",
  "identify-speakers": "speakers",
  "find-moments": "best part|best parts|make clips|screenshot from video",
  "find-moments,add-captions": "highlights",
  "add-captions": "words on video",
  // Speech to Text saves plain text on the website, so it comes second.
  "add-captions,transcribe": "subtitle|subtitles|closed captions|text on video",
  "remove-music": "acapella|voice only|extract music",
  "remove-music,add-captions": "karaoke",
};
const phrases = new Map(Object.entries(words).flatMap(([ids, list]) => list.split("|").map(phrase => [phrase, ids.split(",")])));

/** The tools a short search names, likeliest first, or null. */
export function boxWords(query) {
  const q = query.toLowerCase().replace(/[\W_]+/g, " ").trim().replace(/ (?:a|the|my|this) /g, " ");
  // One slip in a longer word is still that word. Short ones are too close to others.
  return phrases.get(q) ?? (q.length > 7 ? [...phrases].find(([phrase]) => phrase.length > 7 && withinOneEdit(q, phrase))?.[1] : null) ?? null;
}
