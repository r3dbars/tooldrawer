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
// opens on Text to Speech and switches once the tool result arrives, so only the
// tool's own panel counts; the body is a last resort if the structure ever changes.
function panelRoot(app, doc = docOf(app)) {
  if (!doc) return null;
  const own = doc.querySelector(`main[data-panel="${app.tool}"]`);
  if (own) return own;
  return doc.querySelector('main[data-panel]') ? null : doc.body;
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

function readState(app) {
  const root = panelRoot(app);
  if (!root) return { tool: app?.tool, state: 'idle', label: 'Opening…', progress: null };
  const kind = kindOf(app.tool, root);
  const s = kind === 'voice' ? readVoice(root) : kind === 'transcribe' ? readTranscribe(root) : readStudio(root);
  return { tool: app.tool, ...s, progress: round(s.progress) };
}

// ---------- watching ----------

// giveFile pokes an app's watchers right after handing over a file, so a run that
// finishes within one batching window still reports working, then done.
const watchers = new WeakMap();
const runs = new WeakMap();
const poke = (app) => { for (const emit of watchers.get(app) || []) emit(); };

export function watch(app, onState) {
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
    const key = s.state + '|' + s.label + '|' + s.progress + '|' + (runs.get(app) || 0);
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

async function readyRoot(app, ms = 8000) {
  await Promise.race([app?.ready, wait(ms)]);
  return until(() => {
    const root = panelRoot(app);
    return root && !root.hidden ? root : null;
  }, ms);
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

export async function giveFile(app, file) {
  if (!app || !file) return false;
  const root = await readyRoot(app);
  if (!root) return false;
  if (app.tool === 'voice') return /^text\//.test(file.type || mimeFor(file.name)) ? giveText(root, file) : false;
  const input = root.querySelector('input[type=file]');
  if (!input) return false;
  const before = readState(app);
  // A person would press Cancel, then Start over, before choosing another file.
  if (before.state === 'working' || before.state === 'loading-model') {
    byText(root, /^cancel$/i)?.click();
    await until(() => !/working|loading-model/.test(readState(app).state), 3000);
  }
  const again = byText(root, /^start over$/i);
  if (again && kindOf(app.tool, root) === 'studio') {
    again.click();
    await until(() => readState(app).state === 'idle', 1000);
    poke(app);
  }
  for (const m of root.querySelectorAll('audio, video')) if (!m.paused) m.pause();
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
  const after = await until(() => {
    const s = readState(app);
    return /working|loading-model|done|error/.test(s.state) ? s : null;
  }, 2500);
  return !!after && after.state !== 'error';
}

// Optional: route files dropped onto a mounted panel. The embedded panel ignores
// drops on its photo and audio tools, so the page decides where a dropped file goes.
// onDrop(file, toolForFile(file)) defaults to handing a matching file to this panel.
export function catchDrops(app, onDrop) {
  let win = null;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const over = (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } };
  const drop = (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    const tool = toolForFile(file);
    if (onDrop) onDrop(file, tool);
    else if (tool === app.tool) giveFile(app, file);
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
  Promise.resolve(app?.ready).then(attach);
  app?.iframe?.addEventListener('load', attach);
  return () => { app?.iframe?.removeEventListener('load', attach); detach(); };
}
