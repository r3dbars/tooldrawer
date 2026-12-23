// A chest of drawers. The top drawer is a chat box: ask for something, it tips open, and the right tool comes up out of it.
// The three drawers under it say how to add ToolDrawer to the assistant you already use.
import { app, cmd, icon, openTool, slot, TOOLS } from '../../parts/bits.mjs';

const CONNECT = 'https://claude.ai/customize/connectors?modal=add-custom-connector&amp;connectorName=ToolDrawer&amp;connectorUrl=https%3A%2F%2Ftooldrawer.app%2Fmcp';

// The five requests: which tool stands up, where it is written, what is asked, and the two lines that come back: what has opened, and what to do next.
const TURNS = [
  ['clean', 'claude', 'Use ToolDrawer and take the traffic out of this recording.', 'I’ve opened Clean Up Audio.', 'Choose your recording and it takes the traffic out.'],
  ['voice', 'openai', 'Read this article out loud in George’s voice.', 'I’ve opened Text to Speech and picked George.', 'Press Play to hear it.'],
  ['upscale', 'claude', 'Make this photo bigger.', 'I’ve opened Image Upscaler.', 'Choose your photo and it gets bigger, up to three times as wide.'],
  ['captions', 'openai', 'Put captions on this video.', 'I’ve opened Add Captions.', 'Choose your video and your words appear on it as you say them.'],
  ['reframe', 'claude', 'Make this into a vertical video.', 'I’ve opened Reframe Video.', 'Choose your video. It turns tall and follows whoever is talking.'],
];
// The article, as George reads it in assets/george.mp3. The numbers are the seconds at which he gets to each word.
const ARTICLE = [
  ['Say what you need in your own words, and the right tool opens right there in the chat.', [.13, .35, .58, .75, 1.28, 1.4, 1.63, 1.88, 2.57, 2.67, 2.77, 3.09, 3.52, 4.02, 4.32, 4.64, 4.74, 4.89]],
  ['You pick a file, and the work happens on your own device.', [5.61, 5.93, 6.16, 6.31, 6.99, 7.09, 7.19, 7.47, 7.94, 8.17, 8.52, 8.79]],
];
const article = ARTICLE.map(([line, at]) => `<span>${line.split(' ').map((word, i) => `<b data-at="${at[i]}">${word}</b>${word === 'and' ? '&nbsp;' : ' '}`).join('')}</span>`).join(''); // No line ends on "and".

const prompt = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.5L9 12l-5.5 5.5M12.5 18h8"/></svg>';
const FRONTS = [['add-chatgpt', app.openai, 'Add to ChatGPT'], ['add-claude', app.claude, 'Add to Claude'], ['add-code', prompt, 'Add to your terminal']]
  .map(([id, mark, text]) => [id, `<span class="face"><span class="to">${mark}${text}</span></span>`]);

// Without movement the film rests on the first request, so George can be played from the list.
const hear = `<button class="btn hi hear" type="button">${icon.play}${icon.stop}<span>Play</span></button>`;

const step = (text, action = '') => `<li><p>${text}</p>${action}</li>`;
// The form opens next to this page, because the other steps and the address are here.
const link = (href, text) => `<a class="btn" href="${href}" target="_blank" rel="noopener">${text}<span class="sr"> in a new tab</span>${icon.arrow}</a>`;
// What a phone does differently has to be read before the first step, not after the last.
const phone = text => `<p class="small on-phone">${text}</p>`, later = text => `<span class="on-computer">${text}</span>`;
const GPT = 'On a phone, do this in the browser, not in the app.', CLAUDE = 'On a phone, do this on claude.ai first.';
const INSIDE = [
  `<ol class="steps">${[
    step('In Plugins on chatgpt.com, choose <b>+</b> and then <b class="whole">Add custom MCP server</b>.', phone(GPT) + link('https://chatgpt.com/plugins', 'Open ChatGPT')),
    step('Name it ToolDrawer and paste this address.', cmd('https://tooldrawer.app/mcp', 'the address')),
    step('Choose no authentication. Read the warning, then choose <b class="whole">Create as a plugin</b>, then <b>Install</b>.'),
    step('In a new chat, type <b>@</b> and pick ToolDrawer.'),
  ].join('')}</ol><p class="small">Whether you can add one depends on your plan. ${later(GPT)}</p>`,
  `<ol class="steps">${[
    step('Open the form. It’s already filled in. Check that it says ToolDrawer.', phone(CLAUDE) + link(CONNECT, 'Connect Claude')),
    step('Choose <b>Continue</b>, keep <b class="whole">No sign-in</b>, then choose <b>Add</b>.'),
    step('In a chat, choose <b>+</b>, then <b>Connectors</b>, and turn on ToolDrawer.'),
  ].join('')}</ol><p class="small">The free plan has room for one custom connector. On a team plan, an owner adds it. ${later(CLAUDE)}</p>`,
  `<ul class="steps">${[
    step('Set up your coding agent. This finds Claude Code, Codex, Cursor and a few others, shows you each change, and asks first.', cmd('npx -y tooldrawer@latest install', 'the install command')),
    step('Or use a tool right in the terminal.', cmd('npx -y tooldrawer speak "Hello." -o hello.wav', 'the example command')),
  ].join('')}</ul><p class="small">It runs on Node.js 20.12 or newer and includes seven tools. <a href="/install#agents">All the commands</a></p>`,
].map(inside => `<div class="how">${inside}</div><i class="stand" aria-hidden="true"></i>`); // stand: the place for what stands in the drawer

// What the box can answer a visitor with: a link to each tool, and one to the whole drawer.
const links = TOOLS.map(t => openTool(t.id).replace('<a ', `<a data-tool="${t.id}" data-name="${t.name.replace('&', '&amp;')}" `)).join('') + `<a class="go" data-tool="none" href="#tools">See what’s in it${icon.arrow}</a>`;

export default `<section class="ch ask" id="ask" style="--hold:3"><div class="pin">
<h2 data-in>Or just ask for it.</h2>
<i class="place" aria-hidden="true"></i>
<form class="box print" data-live>
<p class="you" aria-hidden="true"><span class="typed"></span><i class="caret"></i><span class="rest"></span></p>
<div class="said told"><p class="sent" aria-hidden="true"></p><p class="they" aria-hidden="true"></p><p class="article" aria-hidden="true">${article}</p></div>
<button class="btn hi play" type="button" aria-label="Play. George reads the article.">${icon.play}Play</button>
<textarea class="field" rows="2" maxlength="120" aria-label="Ask for something" placeholder="What do you need done?" autocomplete="off" autocapitalize="sentences" enterkeyhint="send"></textarea>
<div class="said mine"><p class="sent"></p><p class="they"></p>${links}</div>
<p class="who"><span data-app="claude">${app.claude}Claude</span><span data-app="openai">${app.openai}ChatGPT</span><span data-app="here">Type a request. It stays on this page.</span></p>
<button class="send" aria-label="Send">${icon.up}${icon.stop}</button>
</form>
<nav class="fronts" aria-label="Add ToolDrawer to your assistant" data-live>${FRONTS.map(([id, label]) => `<a class="front" href="#${id}">${label}</a>`).join('')}</nav>
</div></section>
<div class="ask-add" id="add">
<ul class="script">${TURNS.map(([tool, where, you, opened, next]) => `<li data-tool="${tool}" data-app="${where}"><p class="q">${you}</p><p class="a"><span>${opened}</span> <span>${next}</span></p>${tool === 'voice' ? hear : ''}</li>`).join('')}</ul>
<div class="chest" data-slots>${FRONTS.map(([id, label], i) => slot({ id, label, inside: INSIDE[i] })).join('')}</div>
<p class="small">This is a demo chat. In a real chat, the words your assistant sends to a tool go through our server. Files you choose inside the tool stay on your device.</p>
</div>`;
