// "What else is in the drawer?": the homepage's last moment. A small finder over the
// real tool catalog, ranked with the site search's own ranking. Picking a tool asks
// the page to open it in the chat (onOpen); nothing here talks to an AI.
//
//   import { loadCatalog, createDrawer, bestMatch, matchTool, ASKS } from './drawer.js';
//   const drawer = createDrawer(mountEl, { onOpen: ({ id, name }) => story.openTool({ id, name }) });
//   drawer.start();   // the self-typing search ("audio", "photo", "pdf") until the visitor touches it
//   drawer.stop();
//   await drawer.ready;   // true once the real catalog and drawer.css are in (the box stays hidden until the CSS is)
//   await bestMatch('blur the faces in this photo');   // { id: 'blur-faces', name: 'Blur Faces' }; null for 'hi there'
//   matchTool(tools, text)   // the same match over a catalog you pass in
//
// createDrawer links drawer.css (next to this file) itself unless the page already has.
// The catalog comes from where the site search gets it (chat-search.js): the page's
// #catalog JSON, or the search dialog's data-src module. './rank.js' is the site's
// rank.client.js: scripts/site-assets.mjs bundles it into this module's versioned
// build (/in-chat/drawer.js?v=…), which the homepage loads when the story nears it.
import { rank } from './rank.js';

// The five tools the story shows first carry a gold dot, as in the rest of the page.
const FEATURED = ['voice', 'transcribe', 'clean-audio', 'cutout', 'upscale'];
const CHIPS = [['audio', 'Audio'], ['photo', 'Photos'], ['pdf', 'PDF'], ['video', 'Video']];
const WORDS = ['audio', 'photo', 'pdf'];
// The self-typing search, in ms.
const TYPING = { first: 1400, key: 90, hold: 2200, erase: 40, next: 900 };

// Things to ask an AI that has ToolDrawer. Each names a real tool id, and bestMatch on
// the text finds that same tool. tests/live-panel.test.mjs checks that each id opens.
export const ASKS = [
  { text: 'Use ToolDrawer to blur the faces in this photo.', tool: 'blur-faces' },
  { text: 'Use ToolDrawer to make this PDF searchable.', tool: 'searchable-pdf' },
  { text: 'Use ToolDrawer to bleep the swearing in this clip.', tool: 'bleep' },
  { text: 'Use ToolDrawer to redact the names in this contract.', tool: 'redact' },
  { text: 'Use ToolDrawer to turn these receipts into a spreadsheet.', tool: 'spreadsheet' },
  { text: 'Use ToolDrawer to transcribe this YouTube video.', tool: 'youtube' },
  { text: 'Use ToolDrawer to read my handwritten notes.', tool: 'handwriting' },
  { text: 'Use ToolDrawer to add captions to this video.', tool: 'caption' },
  { text: 'Use ToolDrawer to copy the text from this screenshot.', tool: 'extract' },
  { text: 'Use ToolDrawer to straighten this whiteboard photo.', tool: 'whiteboard' },
  { text: 'Use ToolDrawer to erase the leash from this photo.', tool: 'erase' },
  { text: 'Use ToolDrawer to show who said what in this interview.', tool: 'speaker-turns' },
];

/* ------------------------------------------------------------------ */
/* the catalog and the ranking                                         */
/* ------------------------------------------------------------------ */
let catalogP = null;
async function readCatalog() {
  const inline = document.getElementById('catalog');
  if (inline) return JSON.parse(inline.textContent);
  // The search dialog's versioned module; the same path unversioned if the page has no dialog.
  const src = document.getElementById('find')?.dataset.src || '/in-chat/search-data.js';
  const { tools } = await import(src);
  return tools;
}
export function loadCatalog() {
  if (!catalogP) {
    catalogP = readCatalog().then((tools) => {
      if (!Array.isArray(tools) || !tools.length) throw Error('The tool catalog is empty');
      return tools;
    });
    catalogP.catch(() => { catalogP = null; });
  }
  return catalogP;
}

// What a person types around the request itself.
const LEAD = /^(?:(?:hey|hi|ok|okay|so|please|pls|can you|could you|would you|will you|i want to|i need to|i'd like to|help me|let's|lets|use tooldrawer to|use tool drawer to|with tooldrawer|tooldrawer|open|launch|start|use|try)\b[\s,:]*)+/i;
const TAIL = /\b(?:with|using|in|via) tool ?drawer\b|\bfor me\b|\bplease\b|[.!?…]+$/gi;
const FILLER = new Set([
  'the', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'some', 'and', 'from', 'into', 'with', 'for', 'out', 'all', 'its',
  'their', 'they', 'them', 'can', 'you', 'please', 'tooldrawer', 'what', 'did', 'does', 'take', 'get', 'give', 'put', 'turn',
  'make', 'want', 'need', 'help', 'let', 'have',
]);
// Words that ask for no tool in particular: greetings, tests and questions about the drawer
// itself. Text made only of these and filler opens nothing ("hi there", "test", "what can you do?").
const CHATTER = new Set([
  'hello', 'hey', 'hiya', 'howdy', 'test', 'testing', 'tests', 'thanks', 'thank', 'whats', 'which', 'who', 'how', 'why', 'when',
  'where', 'there', 'here', 'could', 'would', 'will', 'are', 'was', 'show', 'list', 'tell', 'about', 'anything', 'something',
  'everything', 'else', 'other', 'more', 'tool', 'tools', 'drawer', 'stuff', 'thing', 'things', 'cool', 'nice', 'good', 'great',
  'okay', 'yes', 'sure', 'now', 'just', 'like', 'know', 'any', 'one', 'got', 'use', 'try', 'open', 'see', 'hmm', 'lol',
]);
const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !FILLER.has(w) && !CHATTER.has(w));
const brief = (t) => ({ id: t.id, name: t.name });

// A tool's own words: its id, name and tags.
const names = new WeakMap();
const own = (t) => {
  if (!names.has(t)) {
    const text = [t.id, t.name, ...(t.tags || [])].join(' ').toLowerCase();
    names.set(t, { text, tokens: text.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 3) });
  }
  return names.get(t);
};
// Optimal string alignment distance, stopping early past `max`.
function slips(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p2 = null, p1 = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(p1[j] + 1, row[j - 1] + 1, p1[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, p2[j - 2] + 1);
      row.push(d);
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
    p2 = p1;
    p1 = row;
  }
  return p1[b.length];
}
// Whether a word is the tool's own: in its id, name or tags as typed, or one slip from one of
// them (two for long words) when the word is long enough to tell. So "transcirbe" still finds
// Transcribe, but "there" never finds Feedback Themes.
function owns(t, w) {
  const o = own(t);
  if (o.text.includes(w)) return true;
  if (w.length < 6) return false;
  const max = w.length >= 8 ? 2 : 1;
  return o.tokens.some((x) => x[0] === w[0] && slips(w, x, max) <= max);
}

// The top tool for free text, or null when nothing in it asks for a tool. The site ranking
// needs every word of a query to match one tool, which a whole sentence rarely does. So the
// sentence is ranked whole first, then in shorter runs of its words, longest and earliest
// first (the ask usually leads: "bleep … in this clip"). Either way the top tool must own one
// of the words, so a loose match alone opens nothing.
export function matchTool(tools, text) {
  const q = String(text || '').slice(0, 200).replace(TAIL, ' ').replace(LEAD, '').replace(/\s+/g, ' ').trim();
  const ws = [...new Set(words(q))].slice(0, 8);
  if (!ws.length) return null;
  const whole = rank(tools, q);
  // A job no tool can finish (PDF to Word) opens nothing, even if one word matches a tool.
  if (whole.boundary) return null;
  const direct = whole[0];
  if (direct && ws.some((w) => owns(direct, w))) return direct;
  for (let n = ws.length; n > 0; n--) {
    for (let k = 0; k + n <= ws.length; k++) {
      const run = ws.slice(k, k + n);
      const top = rank(tools, run.join(' '))[0];
      if (top && run.some((w) => owns(top, w))) return top;
    }
  }
  return null;
}
export async function bestMatch(query) {
  try {
    const t = matchTool(await loadCatalog(), query);
    return t ? brief(t) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* the finder                                                          */
/* ------------------------------------------------------------------ */
// drawer.css sits next to this file. A page that already links it keeps its own link.
let stylesP = null;
function ensureStyles() {
  if (stylesP) return stylesP;
  const href = new URL('./drawer.css', import.meta.url).pathname;
  let link = [...document.querySelectorAll('link[rel=stylesheet]')].find((l) => l.dataset.tdDrawer != null || new URL(l.href, location.href).pathname === href);
  if (!link) {
    link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.tdDrawer = '';
    document.head.append(link);
  } else if (link.sheet) return (stylesP = Promise.resolve());
  stylesP = new Promise((resolve) => {
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, 3000);
  });
  return stylesP;
}

let uid = 0;
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  n.append(...kids);
  return n;
};
const SEARCH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="m15.2 15.2 5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

export function createDrawer(root, { onOpen, reducedMotion, featured = FEATURED } = {}) {
  const styles = ensureStyles();
  const id = 'tdd' + ++uid;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  // The page's setting or the system's: either one turns the motion off.
  const still = () => reducedMotion === true || motion.matches;

  const count = el('span', { class: 'tdd-count', text: 'Loading tools…' });
  const input = el('input', {
    id: id + '-q', type: 'search', placeholder: 'Search tools', autocomplete: 'off', spellcheck: 'false',
    enterkeyhint: 'go', 'aria-controls': id + '-list', 'aria-describedby': id + '-how',
  });
  const field = el('label', { class: 'tdd-field', for: id + '-q' }, el('span', { class: 'tdd-sr', text: 'Search tools' }), input);
  field.insertAdjacentHTML('afterbegin', SEARCH_ICON);
  const chips = CHIPS.map(([q, label]) => el('button', { type: 'button', 'data-q': q, 'aria-pressed': 'false', text: label }));
  const list = el('ul', { class: 'tdd-list', id: id + '-list', role: 'list', 'aria-label': 'Tools' });
  const status = el('span', { class: 'tdd-sr', role: 'status', 'aria-live': 'polite' });
  const all = el('a', { class: 'tdd-all', href: '/tools' }, 'All tools ', el('span', { 'aria-hidden': 'true', text: '→' }));
  const box = el('div', { class: 'td-drawer', role: 'group', 'aria-labelledby': id + '-name' },
    el('div', { class: 'tdd-head' }, el('span', { class: 'tdd-name', id: id + '-name', text: 'All tools' }), count),
    el('div', { class: 'tdd-find' }, field, el('div', { class: 'tdd-sugg', role: 'group', 'aria-label': 'Suggestions' }, ...chips)),
    list,
    el('div', { class: 'tdd-foot' }, el('span', { class: 'tdd-hint', id: id + '-how', text: 'Pick a tool to open it here.' }), all),
    status,
  );
  if (still()) box.classList.add('is-still');
  // Hidden until drawer.css applies (the sheet shows it); no transitions until ready,
  // so nothing animates from the browser's default button styles.
  box.hidden = true;
  root.append(box);

  let tools = [], items = new Map(), order = [], hits = 0, destroyed = false;
  let autoText = false, touched = false, running = false, visible = true, typing = false, timer = 0, wi = 0, announceT = 0;
  let lastOpen = { id: '', at: 0 };

  function render(catalog) {
    tools = catalog;
    const star = new Set(featured);
    for (const t of tools) {
      const b = el('button', { type: 'button', class: 'tdd-item', 'data-id': t.id, tabindex: '-1' },
        el('span', { class: 'tdd-pill' }, el('i', { 'aria-hidden': 'true' }), t.name));
      if (star.has(t.id)) b.classList.add('is-feat');
      items.set(t.id, b);
      list.append(el('li', {}, b));
    }
    order = tools.slice();
    apply(input.value, false);
  }

  // Ranked hits first, in rank order; the rest of the drawer stays, quieter, after them.
  function apply(value, user, slide = true) {
    const q = value.trim();
    // A longer request that no tool matches in full still lights up to three suggestions.
    const ranked = q ? rank(tools, q, { suggest: true }) : tools;
    // A job no tool can finish lights up only a related tool, and says why.
    const limit = ranked.boundary;
    const found = limit ? tools.filter((t) => limit.instead.includes(t.id)) : ranked;
    const hit = new Set(found);
    const next = q ? [...found, ...tools.filter((t) => !hit.has(t))] : tools.slice();
    hits = found.length;
    move(next, slide);
    list.classList.toggle('is-filtering', !!q);
    next.forEach((t, i) => {
      const b = items.get(t.id);
      b.classList.toggle('is-hit', !!q && i < hits);
      b.classList.toggle('is-top', !!q && i === 0 && hits > 0);
    });
    count.textContent = !tools.length ? 'Loading tools…' : !q ? tools.length + ' tools'
      : limit ? 'No tool for this' : hits === 0 ? 'No matches' : found.suggested ? (hits === 1 ? '1 suggestion' : hits + ' suggestions')
      : hits === 1 ? '1 match' : hits + ' matches';
    const pressed = q.toLowerCase();
    for (const c of chips) c.setAttribute('aria-pressed', String(c.dataset.q === pressed));
    roving(items.get(next[0]?.id));
    list.scrollTop = 0;
    atEnd();
    if (user) {
      clearTimeout(announceT);
      announceT = setTimeout(() => {
        status.textContent = !q ? tools.length + ' tools' : limit ? limit.message : hits ? count.textContent + '. ' + next[0].name + ' first.' : 'No matching tools. Try “audio” or “photo”.';
      }, 450);
    }
  }

  // Reorder the pills; with motion, slide each from where it was (FLIP). All the places are read
  // in one pass before and one after, so a reorder costs two layouts however many tools there are.
  function move(next, slide = true) {
    const same = next.length === order.length && next.every((t, i) => t === order[i]);
    order = next;
    if (same) return;
    const animate = slide && !still() && visible && list.isConnected && tools.length;
    const before = animate ? new Map([...items].map(([k, b]) => [k, b.getBoundingClientRect()])) : null;
    list.append(...next.map((t) => items.get(t.id).parentElement));
    if (!before) return;
    const sliding = [...items.values()].flatMap((b) => b.getAnimations());
    for (const x of sliding) x.cancel();
    const after = new Map([...items].map(([k, b]) => [k, b.getBoundingClientRect()]));
    for (const [k, b] of items) {
      const a = before.get(k), r = after.get(k);
      const dx = a.left - r.left, dy = a.top - r.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      b.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.7,.2,1)' });
    }
  }

  // One Tab stop in the list; arrow keys move between tools.
  function roving(target) {
    for (const b of items.values()) b.tabIndex = b === target ? 0 : -1;
  }
  const buttonsInOrder = () => order.map((t) => items.get(t.id));
  function focusItem(b) {
    if (!b) return;
    roving(b);
    b.focus({ preventScroll: true });
    // Keep the focused tool inside the list without moving the page.
    const lr = list.getBoundingClientRect(), br = b.getBoundingClientRect();
    if (br.top < lr.top) list.scrollTop -= lr.top - br.top + 4;
    else if (br.bottom > lr.bottom) list.scrollTop += br.bottom - lr.bottom + 4;
  }

  function open(id) {
    const t = tools.find((x) => x.id === id);
    if (!t) return;
    const now = performance.now();
    if (lastOpen.id === id && now - lastOpen.at < 700) return;
    lastOpen = { id, at: now };
    items.get(id)?.classList.add('is-open');
    onOpen?.(brief(t));
  }

  /* the visitor */
  function touch() {
    if (touched) return;
    // A word the drawer was still typing or erasing goes; a whole word stays (selected on focus).
    if (autoText && !WORDS.includes(input.value)) {
      input.value = '';
      autoText = false;
      apply('', false);
    }
    touched = true;
    halt();
  }
  // Text the drawer typed by itself is selected on focus, so typing replaces it.
  input.addEventListener('focus', () => {
    touch();
    if (autoText && input.value) setTimeout(() => { if (document.activeElement === input && autoText) input.select(); }, 0);
  });
  // Typing over the drawer's own text replaces it, wherever the click left the caret.
  input.addEventListener('beforeinput', () => {
    if (!autoText) return;
    autoText = false;
    if (input.selectionStart !== 0 || input.selectionEnd !== input.value.length) input.value = '';
  });
  input.addEventListener('input', () => { touch(); autoText = false; apply(input.value, true); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    touch();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusItem(buttonsInOrder()[0]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (input.value.trim() && hits) open(order[0].id);
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      apply('', true);
    }
  });
  for (const c of chips) {
    c.addEventListener('click', () => {
      touch();
      input.value = c.getAttribute('aria-pressed') === 'true' ? '' : c.dataset.q;
      autoText = false;
      apply(input.value, true);
    });
  }
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button.tdd-item');
    if (!b) return;
    touch();
    roving(b);
    open(b.dataset.id);
  });
  list.addEventListener('keydown', (e) => {
    const b = e.target.closest('button.tdd-item');
    if (!b) return;
    const all = buttonsInOrder();
    const i = all.indexOf(b);
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape' || (to < 0 && (e.key === 'ArrowUp' || e.key === 'ArrowLeft'))) {
      e.preventDefault();
      input.focus({ preventScroll: true });
      return;
    }
    if (to === undefined) return;
    e.preventDefault();
    focusItem(all[Math.min(all.length - 1, Math.max(0, to))]);
  });
  // The fade at the bottom says there is more; it goes once the list is at its end.
  const atEnd = () => list.classList.toggle('is-end', list.scrollTop + list.clientHeight >= list.scrollHeight - 2);
  list.addEventListener('scroll', atEnd, { passive: true });
  // The list scrolls inside itself only once the visitor is using the drawer (is-engaged): a
  // page scroll that passes over it, by wheel or by thumb, carries on with the page. Using it is
  // a click or tap in the drawer, the keyboard, or a mouse moved over the list while the page
  // is still.
  let pageScrolledAt = 0;
  const onPageScroll = () => { pageScrolledAt = performance.now(); };
  addEventListener('scroll', onPageScroll, { passive: true });
  const engaged = () => box.classList.contains('is-engaged');
  const engage = () => box.classList.add('is-engaged');
  for (const type of ['click', 'focusin', 'keydown']) box.addEventListener(type, engage);
  list.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && (e.movementX || e.movementY) && performance.now() - pageScrolledAt > 500) engage();
  });
  // A thumb that lands on the drawer may only be scrolling the page past it: a tap (click) counts.
  box.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') touch(); });
  box.addEventListener('click', touch);
  box.addEventListener('focusin', touch);
  list.addEventListener('wheel', () => { if (engaged()) touch(); }, { passive: true });
  list.addEventListener('touchstart', () => { if (engaged()) touch(); }, { passive: true });

  /* the self-typing search */
  // Halting clears a half-typed word without sliding the pills: the drawer is usually going out of view.
  function halt() {
    clearTimeout(timer);
    timer = 0;
    if (typing && !touched) { input.value = ''; autoText = false; apply('', false, false); }
    typing = false;
  }
  function schedule(fn, ms) { clearTimeout(timer); timer = setTimeout(fn, ms); }
  const live = () => running && visible && !touched && !still() && tools.length > 0;
  function typeWord(word, i) {
    if (!live()) return halt();
    typing = autoText = true;
    input.value = word.slice(0, i);
    apply(input.value, false);
    if (i < word.length) schedule(() => typeWord(word, i + 1), TYPING.key);
    else schedule(() => erase(input.value.length), TYPING.hold);
  }
  function erase(i) {
    if (!live()) return halt();
    input.value = input.value.slice(0, i - 1);
    apply(input.value, false);
    if (i > 1) schedule(() => erase(i - 1), TYPING.erase);
    else {
      typing = false;
      wi = (wi + 1) % WORDS.length;
      schedule(() => typeWord(WORDS[wi], 1), TYPING.next);
    }
  }
  function kick() {
    if (!live() || timer) return;
    schedule(() => typeWord(WORDS[wi], 1), TYPING.first);
  }
  // Pause while scrolled away, even if the page forgets to call stop().
  const seen = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) kick(); else halt();
  }, { threshold: 0.35 }) : null;
  seen?.observe(box);
  const onMotion = () => { box.classList.toggle('is-still', still()); if (still()) halt(); else kick(); };
  motion.addEventListener?.('change', onMotion);

  // Resolves true once the real catalog is in the list and the styles have loaded.
  const settle = () => { box.hidden = false; requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('is-ready'))); };
  styles.then(settle);
  const ready = Promise.all([loadCatalog(), styles]).then(([catalog]) => {
    if (destroyed) return false;
    render(catalog);
    kick();
    return true;
  }, () => {
    if (destroyed) return false;
    count.textContent = 'Could not load the tools';
    list.replaceWith(el('p', { class: 'tdd-error' }, 'The tool list did not load. ', el('a', { href: '/tools', text: 'See all tools' }), '.'));
    return false;
  });

  return {
    el: box,
    ready,
    start() { running = true; kick(); },
    stop() { running = false; halt(); },
    async search(q) {
      touch();
      await ready;
      input.value = String(q ?? '');
      autoText = false;
      if (tools.length) apply(input.value, false);
      return order.slice(0, input.value.trim() ? hits : order.length).map(brief);
    },
    focus(options = { preventScroll: true }) { input.focus(options); },
    destroy() {
      destroyed = true;
      running = false;
      halt();
      clearTimeout(announceT);
      removeEventListener('scroll', onPageScroll);
      seen?.disconnect();
      motion.removeEventListener?.('change', onMotion);
      box.remove();
    },
  };
}
