// Questions. In the HTML this is a plain list: a heading, questions that open, and an answer in each one. The dark cabinet is only
// what it looks like. Without 3D, or on a screen that is too low for a wall, the same list shows as the page's ordinary wide drawers.
//
// `wide` and `tall` say where a drawer hangs, as column,row counted from 0. The wide wall is six drawers across and four
// down, the tall one (phones and upright tablets) two across and seven down. A third number is how many columns it takes.
import { SITE, slot } from '../../parts/bits.mjs';

const QUESTIONS = [
  { id: 'q-install', wide: '2,0', tall: '0,1', ask: 'Do I have to install anything?', answer: 'No. The tools open in your browser. The first time you use one, it downloads its AI model and keeps it for next time: 3 to 35&nbsp;MB for most tools, over 500&nbsp;MB for Remove Fillers &amp; Pauses and Add Captions. In a private window it has to download again.' },
  { id: 'q-upload', wide: '5,0', tall: '1,1', ask: 'Do my files get uploaded?', answer: 'No. On this website your own device does the work, and your files are never uploaded. In ChatGPT or Claude, choose the file in the panel that opens. Anything you attach to the chat itself goes to the chat company.' },
  { id: 'q-collect', wide: '1,1', tall: '1,2', ask: 'What data do you collect?', answer: `Small reports on how a tool ran: which one, how long it took, whether it worked, and what kind of device and browser you have. They never contain your words, your files or file names, and you can switch them off on the <a href="${SITE}/support#usage">Help page</a>. If ChatGPT or Claude opens a tool for you, our server also gets the text it sends along, but not your files.` },
  { id: 'q-phone', wide: '5,1', tall: '0,3', ask: 'Does it work on my phone?', answer: 'The sound and photo tools do. For long recordings use a computer, because a phone has less memory. The three video tools need Chrome on a&nbsp;computer.' },
  { id: 'q-offline', wide: '0,2', tall: '0,4', ask: 'Does it work offline?', answer: 'Not the website. It needs a connection to open, even though the work happens on your device. There is also a version for your terminal, and that one can run with the internet off, once its models are downloaded.' },
  { id: 'q-languages', wide: '3,2', tall: '1,4', ask: 'Which languages?', answer: 'English, for every tool that works with words: Text to Speech, Speech to Text, Add Captions and Remove Fillers &amp; Pauses. The photo tools don’t need a language.' },
  { id: 'q-files', wide: '1,3', tall: '0,5', ask: 'What kind of file do I get?', answer: 'A&nbsp;WAV from Text to Speech and Clean Up Audio, a PNG from the photo tools, and an MP4 or a WebM from the video tools. Speech to Text gives you text to copy, or a TXT file.' },
  { id: 'q-bad', wide: '3,3', tall: '0,6', ask: 'What is it bad at?', answer: 'Spelling names it has never heard. Cutting out glass and fine hair. Taking out an echo or a second voice. Making small print readable in a blurry photo. Always check names and numbers before you rely on them.' },
  // On the wall this is the first drawer, and the headline is its label.
  { id: 'q-top', wide: '0,0,2', tall: '0,0,2', ask: 'Something else?', answer: 'If it isn’t in one of these drawers, <a href="mailto:hello@tooldrawer.app">ask Justin</a>.' },
];
// Every other drawer opens too. Three of them have something in them.
const JUSTIN = `<p class="sr">Justin, who makes ToolDrawer, is hiding in here. He looks up and says:</p><p class="says"><span>You found me.</span></p>
<i class="hole" aria-hidden="true"><i class="tuft ember"></i><i class="tuft lit"></i><i class="him"><i class="hair"></i><i class="eyes"></i><i class="mouth"></i></i></i><i class="hands" aria-hidden="true"></i>`;
const BLANKS = [
  { id: 'q-justin', wide: '4,3', tall: '1,6', inside: JUSTIN },
  { id: 'q-bulb', wide: '4,1', tall: '0,2', inside: '<p class="sr">A light bulb. While this drawer is open, it lights up the whole wall.</p>' },
  { id: 'q-scissors', wide: '2,2', tall: '1,3', inside: '<p class="sr">A pair of scissors, and a note:</p><p class="note">So that’s where they went.</p>' },
  { id: 'q-e1', tall: '1,5' },
  ...['3,0', '4,0', '0,1', '2,1', '3,1', '1,2', '4,2', '5,2', '0,3', '2,3', '5,3'].map((wide, i) => ({ id: `q-e${i + 2}`, wide })),
];

// slot() writes an ordinary drawer. This adds what the wall needs, and stops the build if slot() ever writes it differently.
const swap = (html, was, is) => {
  if (!html.includes(was)) throw new Error(`questions: slot() no longer writes ${was}`);
  return html.replace(was, is);
};
const onWall = (html, kind, { wide = '', tall = '' }) => swap(html, 'class="slot"', `class="slot ${kind}" data-wide="${wide}" data-tall="${tall}"`);
// The last two words of an answer stay together, or the last one ends up alone on a line.
const together = text => text.replace(/ ([^\s<>]+)$/, '&nbsp;$1');
const question = q => onWall(slot({ id: q.id, label: `<span>${q.ask}</span>`, inside: `<p>${together(q.answer)}</p>` }), 'answer', q);
// The arrow keys walk to these, Tab skips them, so nine presses are enough to get past the wall.
const blank = b => {
  const html = slot({ id: b.id, label: '<span class="sr">Drawer without a label</span>', inside: b.inside ?? '<p class="sr">Empty.</p>' });
  return swap(onWall(html, b.inside ? 'blank' : 'blank empty', b), 'class="front"', 'class="front" tabindex="-1"');
};

export default `<section class="ch questions" id="questions" style="--hold:.9"><div class="pin"><div class="in">
<h2>Anything else?</h2>
<div data-slots>
${QUESTIONS.map(question).join('\n')}
<div role="group" aria-label="Drawers without a label" data-live>
${BLANKS.map(blank).join('\n')}
<p class="note" hidden>You’re thorough.</p>
</div>
</div>
</div></div></section>`;
