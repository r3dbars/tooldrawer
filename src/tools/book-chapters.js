// How Audiobook and Listening Queue turn text into chapters of spoken sentences, shared with
// the quality benchmark (scripts/bench) so it scores the chapters the panel narrates.
import { splitSentences } from "./voice-sentences.js";

// A chapter starts at a sentence beginning "Chapter " or once it would pass this many characters.
export const CHAPTER_CHARS = 2400;
// The longest book part the panel narrates at once.
export const BOOK_CHARS = 30000;
// Silence after every narrated sentence, in seconds.
export const SENTENCE_PAUSE_S = 0.18;

// Sentences grouped into chapters, in reading order.
export function bookChapters(text) {
  const chapters = [];
  let length = 0;
  for (const s of splitSentences(text)) {
    if (!chapters.length || length + s.length > CHAPTER_CHARS || /^chapter\s/i.test(s)) {
      chapters.push([]);
      length = 0;
    }
    chapters.at(-1).push(s);
    length += s.length;
  }
  return chapters;
}

// Listening Queue: the chosen sections in order, each announced as a chapter.
export const queueText = (sections) => sections.map((text, i) => "Chapter " + (i + 1) + ".\n" + text).join("\n\n");
