// Help with a script of the person's own. voice.js loads it once they have one.

// Short words that turn up in nearly every sentence. They tell the language a
// script is in without sending it anywhere. Words the two sides share are left out.
const OTHER = /^(?:le|la|les|un|une|des|du|de|et|est|je|tu|il|nous|vous|que|qui|pour|dans|avec|pas|ne|sur|ce|cette|sont|au|el|los|las|del|al|y|en|con|por|para|es|su|mi|muy|pero|der|das|und|ist|nicht|ein|eine|ich|wir|sie|mit|zu|von|den|dem|auf|für|di|che|non|sono|per|não|uma|em)$/i;
const ENGLISH = /^(?:the|and|of|to|is|are|it|that|this|for|with|you|your|i|my|we|they|he|she|his|her|not|have|has|be|at|from|our|can|or|by)$/i;

// True when a script is clearly in another language. English with a borrowed
// phrase or a few names is not. In a name the next word has a capital: Las
// Vegas, Rio de Janeiro. So a word counts only before a small letter.
export function otherLanguage(text) {
  const words = text.match(/\p{L}+/gu) || [];
  const other = words.filter((word, i) => OTHER.test(word) && /^\p{Ll}/u.test(words[i + 1]));
  return words.length > 7 && new Set(other.map(word => word.toLowerCase())).size > 2 &&
    other.length > 2 * words.filter(word => ENGLISH.test(word)).length;
}

// Where sentence `index` begins and ends in the raw script. The sentences on
// screen have lost their marks, links and line breaks, so their lengths do not
// add up. Their words are still there, in the same order.
export function place(text, sentences, index) {
  let from = 0, to = 0;
  for (let i = 0; i <= index; i++) {
    let first = -1;
    for (const word of sentences[i].text.match(/[\p{L}\p{N}]+/gu) || []) {
      const at = text.indexOf(word, to);
      if (at < 0) continue;
      if (first < 0) first = at;
      to = at + word.length;
    }
    if (first >= 0) from = first;
  }
  // Take in the quotes and full stops that touch the words.
  while (from && /\S/.test(text[from - 1])) from--;
  while (to < text.length && /\S/.test(text[to])) to++;
  return [from, to];
}

// Puts the person on the sentence they pressed. A lone sentence is the whole
// script, so the cursor stays at its end.
export function land(editor, sentences, index, chat) {
  if (!sentences[1] || !sentences[index]) return;
  const text = editor.value, [from, to] = place(text, sentences, index);
  // The text up to the end of the sentence is as tall as the way down to it.
  editor.value = text.slice(0, to);
  const down = editor.scrollHeight, box = editor.clientHeight;
  editor.value = text;
  // In a chat a tap never selects the script, so the next key adds to it.
  editor.setSelectionRange(chat ? to : from, to);
  editor.scrollTop = down > box ? down - box * .85 : 0;
}

// The first sentence the last take did not have, when most are the same and so
// is the voice. Otherwise 0, the top.
export function firstFix(sentences, voice, [madeVoice, made] = []) {
  if (voice !== madeVoice) return 0;
  const had = new Set(made.map(sentence => sentence.text)), fixed = sentences.filter(text => !had.has(text));
  return fixed.length * 2 < sentences.length ? Math.max(0, sentences.indexOf(fixed[0])) : 0;
}
