// The demo uses each panel’s native controls and file inputs.
export const SAMPLES = {
  transcribe: { url: '/examples/podcast.mp3', name: 'podcast.mp3' },
  'clean-audio': { url: '/examples/original.mp3', name: 'recording.mp3' },
  cutout: { url: '/examples/daisy.png', name: 'daisy.png' },
  upscale: { url: '/examples/butterfly.png', name: 'butterfly.png' },
};

const MIME = {
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm', webm: 'video/webm', mp4: 'video/mp4', mov: 'video/quicktime',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
  heic: 'image/heic', bmp: 'image/bmp', txt: 'text/plain', md: 'text/markdown',
};
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'weba', 'webm', 'mp4', 'mov']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'heic', 'bmp']);
const ext = (name) => (/\.([a-z0-9]+)$/i.exec(String(name || '')) || [])[1]?.toLowerCase() || '';
const mimeFor = (name) => MIME[ext(name)] || '';

const fetched = new Map();
// Fetch a sample once per page and hand out a fresh File each time.
export async function sampleFile(tool) {
  const sample = SAMPLES[tool];
  if (!sample) throw Error('No sample file for ' + tool);
  if (!fetched.has(tool)) {
    fetched.set(tool, fetch(sample.url).then((res) => {
      if (!res.ok) throw Error('Could not load ' + sample.url + ' (' + res.status + ')');
      return res.blob();
    }).catch((e) => { fetched.delete(tool); throw e; }));
  }
  const blob = await fetched.get(tool);
  return new File([blob], sample.name, { type: mimeFor(sample.name) || blob.type });
}

// A sensible tool for a visitor's own file. The story's own file names keep their
// moment; other audio or video goes to Transcribe, other images to Cutout (Upscaler
// only takes small photos, which we can't know without decoding).
export function toolForFile(file) {
  if (!file) return null;
  const name = String(file.name || '').toLowerCase();
  for (const [tool, sample] of Object.entries(SAMPLES)) if (name === sample.name) return tool;
  if (name === 'original.mp3') return 'clean-audio';
  const type = String(file.type || mimeFor(name)).toLowerCase();
  if (type.startsWith('audio/') || type.startsWith('video/') || AUDIO_EXT.has(ext(name))) return 'transcribe';
  if (type.startsWith('image/') || IMAGE_EXT.has(ext(name))) return 'cutout';
  return null;
}

// ---------- reading the panel ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();

function docOf(app) {
  try {
    const doc = app?.doc?.() || app?.iframe?.contentDocument;
    return doc && doc.documentElement && doc.location?.href !== 'about:blank' ? doc : null;
  } catch {
    return null;
  }
}

// Shown = not inside a [hidden] subtree and not display:none up to the panel root.
function shown(el, root) {
  if (!el || !el.isConnected || el.hidden || el.closest('[hidden]')) return false;
  const win = el.ownerDocument.defaultView;
  for (let n = el; n && n !== root?.parentElement; n = n.parentElement) {
    if (n.hidden || n.style.display === 'none' || win.getComputedStyle(n).display === 'none') return false;
  }
  return true;
}

// data-panel is the panel's own routing key (tool ids), not styling. Every frame
// opens on Text to Speech and switches once the tool result arrives, so until the
// tool's own panel exists nothing counts; the body is a last resort if the structure
// ever changes.
// A panel can also move on in place through its own next-step buttons: Audio Enhancer's
// "Transcribe" shows Transcribe, Cutout's "Upscale transparent PNG" shows Photo
// Upscaler. The panel keeps the tool's own panel, hidden, and shows the other one.
// State is then read from the panel that shows when it is one of the five tools read
// closely below; for any other tool (Redact, Sort notes, the library) the tool's own
// panel stands in.
const READ = new Set(['voice', 'transcribe', 'clean-audio', 'cutout', 'upscale']);
const mains = (doc) => [...doc.querySelectorAll('main[data-panel]')];
const visibleMain = (doc) => mains(doc).find((p) => !p.hidden) || null;
const ownMain = (app, doc) => mains(doc).find((p) => p.dataset.panel === app?.tool) || null;
const toolOf = (app, root) => root?.dataset?.panel || app?.tool;

function panelRoot(app, doc = docOf(app)) {
  if (!doc) return null;
  const own = ownMain(app, doc);
  if (!own) return doc.querySelector('main[data-panel]') ? null : doc.body;
  if (!own.hidden) return own;
  const shows = visibleMain(doc);
  return shows && (READ.has(shows.dataset.panel) || shows.dataset.panel === app.tool) ? shows : own;
}

// The tool the panel shows now: the tool's own id until it moves on in place, then
// the other tool's id. null while the panel is still opening.
export function shownTool(app) {
  const doc = docOf(app);
  if (!doc) return null;
  if (!ownMain(app, doc)) return doc.querySelector('main[data-panel]') ? null : app?.tool || null;
  return visibleMain(doc)?.dataset.panel || app.tool;
}

// Whether a panel takes this file: Text to Speech takes plain text and Markdown; the
// others take what their own file input's accept list names (MIME types, type/*
// wildcards, .ext). `file` can be a { type, name } stand-in while a drag is in flight.
function takes(tool, root, file) {
  const type = String(file?.type || mimeFor(file?.name)).toLowerCase();
  const name = String(file?.name || '').toLowerCase();
  if (tool === 'voice') return /^text\/(plain|markdown)$/.test(type) || /\.(txt|md)$/.test(name);
  const input = root?.querySelector('input[type=file]');
  if (!input) return false;
  const accept = String(input.accept || '').split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (!accept.length) return true;
  return accept.some((a) => (a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : type === a));
}

// Where giveFile would put this file: the tool the panel shows, if that tool takes it;
// otherwise the tool's own panel (giveFile switches back to it) if that one takes it;
// otherwise null. With { own: true } only the tool's own panel is considered.
export function whereFileGoes(app, file, { own: ownOnly = false } = {}) {
  const doc = docOf(app);
  if (!doc || !file) return null;
  const own = ownMain(app, doc);
  if (!own) return doc.querySelector('main[data-panel]') ? null : takes(app.tool, doc.body, file) ? app.tool : null;
  const shows = visibleMain(doc);
  if (!ownOnly && shows && shows !== own && takes(shows.dataset.panel, shows, file)) return shows.dataset.panel;
  return takes(app.tool, own, file) ? app.tool : null;
}

const buttons = (root) => [...root.querySelectorAll('button')];
const label = (b) => (b.getAttribute('aria-label') || text(b)).trim();
const byText = (root, re) => buttons(root).find((b) => re.test(text(b)) && shown(b, root));
const PLAY = /^(play|pause|generating audio|buffering)$/i;

function kindOf(tool, root) {
  if (tool === 'voice') return 'voice';
  if (root.querySelector('[role=region][aria-label="Transcript" i]')) return 'transcribe';
  return 'studio';
}

const percent = (s) => { const m = /(\d+(?:\.\d+)?)\s*%/.exec(s || ''); return m ? Math.min(1, Number(m[1]) / 100) : null; };
const ofCount = (s) => { const m = /(\d+)\s+of\s+(\d+)/i.exec(s || ''); return m ? (Number(m[1]) - 1) / Number(m[2]) : null; };
const LOADING = /loading|download|preparing (voice|transcription)|fetching|trying another way/i;
const round = (p) => (p == null || !Number.isFinite(p) ? null : Math.round(Math.max(0, Math.min(1, p)) * 100) / 100);

function playingMedia(root) {
  return [...root.querySelectorAll('audio, video')].find((m) => !m.paused && !m.ended && m.readyState > 2) || null;
}

function alertText(root) {
  const alert = [...root.querySelectorAll('[role=alert]')].find((a) => shown(a, root) && text(a));
  return alert ? text(alert) : '';
}

function readVoice(root) {
  const play = buttons(root).find((b) => PLAY.test(b.getAttribute('aria-label') || ''));
  const aria = (play?.getAttribute('aria-label') || '').toLowerCase();
  const status = [...root.querySelectorAll('[role=status]')].find((s) => shown(s, root) && text(s));
  const said = text(status);
  const error = alertText(root);
  if (error) return { state: 'error', label: error, progress: null };
  const retry = byText(root, /^try again$/i);
  if (retry) return { state: 'error', label: said || 'Text to Speech could not start here', progress: null };
  if (aria === 'pause') return { state: 'playing', label: 'Playing', progress: null };
  if (aria === 'generating audio' || aria === 'buffering' || /^preparing/i.test(said)) {
    if (/preparing voice|trying another way|download/i.test(said)) return { state: 'loading-model', label: said, progress: percent(said) };
    return { state: 'working', label: said || (aria === 'buffering' ? 'Buffering' : 'Generating audio'), progress: ofCount(said) };
  }
  if (root.querySelector('[role=slider][aria-disabled="false"]')) return { state: 'done', label: said || 'Ready to play', progress: null };
  return { state: 'idle', label: said, progress: null };
}

function readTranscribe(root) {
  const error = alertText(root);
  const busy = !!root.querySelector('[aria-busy="true"]');
  const bar = [...root.querySelectorAll('[role=progressbar]')].find((b) => shown(b, root));
  const named = bar?.getAttribute('aria-labelledby');
  const said = named ? named.split(/\s+/).map((id) => text(root.ownerDocument.getElementById(id))).join(' ').trim() : text(bar);
  const stopRec = buttons(root).find((b) => /^stop recording$/i.test(b.getAttribute('aria-label') || ''));
  if (busy || bar) {
    const progress = bar?.hasAttribute('aria-valuenow') ? Number(bar.getAttribute('aria-valuenow')) / 100 : null;
    return { state: LOADING.test(said) ? 'loading-model' : 'working', label: said || 'Working…', progress };
  }
  if (stopRec) return { state: 'working', label: 'Recording…', progress: null };
  if (error) return { state: 'error', label: error, progress: null };
  if (playingMedia(root)) return { state: 'playing', label: 'Playing the recording', progress: null };
  const region = root.querySelector('[role=region][aria-label="Transcript" i]');
  if (shown(region, root)) {
    const out = [...region.querySelectorAll('[tabindex], .tx-out, textarea')].find((e) => shown(e, root) && (e.value || text(e)));
    return { state: 'done', label: 'Done', progress: null, text: out ? (out.value || text(out)) : '' };
  }
  return { state: 'idle', label: '', progress: null };
}

function readStudio(root) {
  const bar = [...root.querySelectorAll('progress')].find((p) => shown(p, root));
  const status = root.querySelector('[role=status]');
  const said = text(status);
  const choose = buttons(root).find((b) => /^choose\b/i.test(label(b)));
  if (bar) {
    let progress = bar.hasAttribute('value') ? bar.value / (bar.max || 1) : null;
    const mb = /(\d+(?:\.\d+)?)\s*MB/i.exec(said);
    const total = /~\s*(\d+(?:\.\d+)?)\s*MB/i.exec(text(choose));
    // Cutout reports MB loaded and its Choose button names the model size (~44 MB).
    if (progress == null && mb && total) progress = Math.min(0.99, Number(mb[1]) / Number(total[1]));
    return { state: LOADING.test(said) ? 'loading-model' : 'working', label: said || 'Working…', progress };
  }
  const error = alertText(root);
  if (error) return { state: 'error', label: error, progress: null };
  const result = choose ? !shown(choose, root) : !!byText(root, /^start over$/i);
  if (said && (!result || byText(root, /^retry$/i))) return { state: 'error', label: said, progress: null };
  if (playingMedia(root)) return { state: 'playing', label: 'Playing', progress: null };
  if (result) return { state: 'done', label: 'Done', progress: null };
  return { state: 'idle', label: said, progress: null };
}

function readRoot(tool, root) {
  const kind = kindOf(tool, root);
  const s = kind === 'voice' ? readVoice(root) : kind === 'transcribe' ? readTranscribe(root) : readStudio(root);
  return { ...s, progress: round(s.progress) };
}

// `shows` is the tool whose panel was read (see panelRoot); it can differ from `tool`.
function readState(app) {
  const root = panelRoot(app);
  if (!root) return { tool: app?.tool, shows: app?.tool, state: 'idle', label: 'Opening…', progress: null };
  const shows = toolOf(app, root);
  return { tool: app.tool, shows, ...readRoot(shows, root) };
}

// ---------- watching ----------

// giveFile pokes an app's watchers right after handing over a file, so a run that
// finishes within one batching window still reports working, then done.
const watchers = new WeakMap();
const runs = new WeakMap();
const poke = (app) => { for (const emit of watchers.get(app) || []) emit(); };

export function watch(app, onState) {
  if (!app?.iframe) return () => {};
  let doc = null, observer = null, timer = 0, last = '', stopped = false;
  const onMedia = () => schedule();
  function detach() {
    observer?.disconnect();
    observer = null;
    if (doc) for (const t of ['play', 'playing', 'pause', 'ended', 'emptied']) doc.removeEventListener(t, onMedia, true);
    doc = null;
  }
  function attach() {
    const next = docOf(app);
    if (next === doc) return;
    detach();
    if (!next) return;
    doc = next;
    observer = new doc.defaultView.MutationObserver(schedule);
    observer.observe(doc, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['hidden', 'aria-label', 'aria-busy', 'aria-valuenow', 'aria-disabled', 'value', 'disabled'],
    });
    for (const t of ['play', 'playing', 'pause', 'ended', 'emptied']) doc.addEventListener(t, onMedia, true);
  }
  function emit() {
    if (stopped) return;
    attach();
    let s;
    try { s = readState(app); } catch (e) { s = { tool: app?.tool, state: 'error', label: String(e?.message || e), progress: null }; }
    const key = s.state + '|' + s.label + '|' + s.progress + '|' + s.shows + '|' + (runs.get(app) || 0);
    if (key === last) return;
    last = key;
    try { onState(s); } catch (e) { console.error(e); }
  }
  // Batch changes from playback and download progress.
  function schedule() {
    if (timer || stopped) return;
    timer = setTimeout(() => { timer = 0; emit(); }, 80);
  }
  app.iframe.addEventListener('load', schedule);
  setTimeout(emit, 0);
  if (!watchers.has(app)) watchers.set(app, new Set());
  watchers.get(app).add(emit);
  return function unsubscribe() {
    stopped = true;
    watchers.get(app)?.delete(emit);
    app.iframe.removeEventListener('load', schedule);
    clearTimeout(timer);
    detach();
  };
}

// ---------- acting ----------

async function until(fn, ms = 2000, step = 50) {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v || performance.now() > end) return v;
    await wait(step);
  }
}

// The panel has had its tool result: the tool's own panel exists (shown or not).
async function loaded(app, ms = 8000) {
  await Promise.race([Promise.resolve(app?.ready).catch(() => {}), wait(ms)]);
  return until(() => {
    const doc = docOf(app);
    if (!doc) return null;
    return ownMain(app, doc) || (doc.querySelector('main[data-panel]') ? null : doc.body);
  }, ms);
}

// Switch the panel back to the tool's own panel through the panel's own tool switcher,
// the way a person would: open the switcher, pick the tool (searching for it when the
// switcher only lists a few). Focus that was on this page goes back where it was.
async function showOwn(app) {
  const doc = docOf(app);
  const own = doc && ownMain(app, doc);
  if (!own) return doc && !doc.querySelector('main[data-panel]') ? doc.body : null;
  if (!own.hidden) return own;
  const sw = doc.getElementById('toolSwitch');
  if (!sw || sw.disabled) return null;
  const before = document.activeElement;
  const item = () => doc.querySelector(`#toolDrawer button.dr-item[data-tool="${CSS.escape(app.tool)}"]`)
    || doc.querySelector(`button.dr-item[data-tool="${CSS.escape(app.tool)}"]`);
  try {
    if (sw.getAttribute('aria-expanded') !== 'true') sw.click();
    let pick = await until(item, 1200);
    const search = doc.getElementById('drawerSearch');
    if (!pick && search) {
      search.value = app.tool.replace(/-/g, ' ');
      search.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      pick = await until(item, 2500);
    }
    if (pick) pick.click();
    const root = await until(() => (own.hidden ? null : own), 2000);
    if (!root && sw.getAttribute('aria-expanded') === 'true') doc.querySelector('[data-close-drawer]')?.click();
    return root;
  } finally {
    if (before && before !== document.activeElement && before !== app.iframe && before !== document.body && before.isConnected) {
      before.focus({ preventScroll: true });
    }
  }
}

// Text to Speech has no file input. A text file goes in the way a person pastes a
// script: open the script editor, replace its text, leave the editor.
async function giveText(root, file) {
  const value = (await file.text()).trim();
  const reader = root.querySelector('#v-reader');
  const editor = root.querySelector('#v-editor');
  if (!value || !editor) return false;
  const current = shown(editor, root) ? editor.value : text(reader);
  if (current.replace(/\s+/g, ' ').trim() === value.replace(/\s+/g, ' ')) return true;
  if (!shown(editor, root)) reader?.click();
  if (!shown(editor, root)) return false;
  const win = root.ownerDocument.defaultView;
  editor.focus();
  editor.value = value;
  editor.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
  editor.blur();
  return true;
}

const BUSY = /working|loading-model/;
const sign = (s) => s.state + '|' + s.label + '|' + (s.text || '');

// Choose the file in the panel's own file input, as a person would.
async function handTo(app, root, tool, file) {
  if (tool === 'voice') return /^text\//.test(file.type || mimeFor(file.name)) ? giveText(root, file) : false;
  if (!root.querySelector('input[type=file]')) return false;
  const read = () => readRoot(tool, root);
  // A person would press Cancel, then Start over, before choosing another file.
  if (BUSY.test(read().state)) {
    byText(root, /^cancel$/i)?.click();
    await until(() => !BUSY.test(read().state), 3000);
  }
  const again = byText(root, /^start over$/i);
  if (again && kindOf(tool, root) === 'studio') {
    again.click();
    await until(() => read().state === 'idle', 1000);
    poke(app);
  }
  for (const m of root.querySelectorAll('audio, video')) if (!m.paused) m.pause();
  const before = sign(read());
  // Build the File and FileList inside the panel's own window, so the panel's
  // `instanceof Blob` checks see a native object (Transcribe uses one to offer replay).
  const win = root.ownerDocument.defaultView;
  const own = new win.File([file], file.name, { type: file.type || mimeFor(file.name), lastModified: file.lastModified });
  const list = new win.DataTransfer();
  list.items.add(own);
  const target = root.querySelector('input[type=file]');
  target.files = list.files;
  target.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
  target.dispatchEvent(new win.Event('change', { bubbles: true }));
  runs.set(app, (runs.get(app) || 0) + 1);
  poke(app);
  // Taken once the panel starts on it, or lands on a new result. A result that was
  // already showing does not count.
  const after = await until(() => {
    const s = read();
    return BUSY.test(s.state) || (/done|error/.test(s.state) && sign(s) !== before) ? s : null;
  }, 2500);
  return !!after && after.state !== 'error';
}

// Hand a file to the panel. On the tool's own panel it goes in as it always has. Once
// the panel has moved on in place, it goes to the tool the panel shows if that tool
// takes it (see whereFileGoes); otherwise, or with { own: true }, the panel first
// switches back to the tool's own panel. Resolves true only once the panel has really
// taken the file; false (never a throw) when it cannot.
export async function giveFile(app, file, { own: ownOnly = false } = {}) {
  try {
    if (!app || !file || !(await loaded(app))) return false;
    const where = whereFileGoes(app, file, { own: ownOnly });
    if (!where) return false;
    const doc = docOf(app);
    const root = where === app.tool ? await showOwn(app) : mains(doc).find((p) => !p.hidden && p.dataset.panel === where);
    if (!root || root.hidden) return false;
    return await handTo(app, root, where, file);
  } catch {
    return false;
  }
}

// Optional: route files dropped onto a mounted panel. The embedded panel ignores
// drops on its photo and audio tools, so the page decides where a dropped file goes:
// onDrop(file, toolForFile(file), whereFileGoes(app, file)). Without onDrop the panel
// keeps any file that it, or the tool it now shows, takes.
export function catchDrops(app, onDrop) {
  let win = null;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const over = (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const drop = (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    const where = whereFileGoes(app, file);
    if (onDrop) onDrop(file, toolForFile(file), where);
    else if (where) giveFile(app, file);
  };
  const attach = () => {
    const next = docOf(app);
    if (next === win) return;
    detach();
    win = next;
    win?.addEventListener('dragover', over, true);
    win?.addEventListener('drop', drop, true);
  };
  const detach = () => {
    win?.removeEventListener('dragover', over, true);
    win?.removeEventListener('drop', drop, true);
    win = null;
  };
  Promise.resolve(app?.ready).then(attach, () => {});
  app?.iframe?.addEventListener('load', attach);
  return () => { app?.iframe?.removeEventListener('load', attach); detach(); };
}
