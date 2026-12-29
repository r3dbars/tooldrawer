const search = document.querySelector("input");
const task = document.querySelector("#job");
const license = document.querySelector("#license");
const output = document.querySelector("output");
const columns = document.querySelector(".cols");
const results = document.querySelector("section");
const button = document.querySelector("main button");
const BATCH = 25;
// The tasks and licenses whose Hugging Face tag does not read well with its hyphens removed.
const names = {
  "automatic-speech-recognition": "Speech to text", "image-text-to-text": "Image and text to text",
  "audio-text-to-text": "Audio and text to text", "fill-mask": "Fill in missing words",
  "zero-shot-classification": "Zero-shot text classification", "zero-shot-image-classification": "Zero-shot image classification",
  "zero-shot-object-detection": "Zero-shot object detection", "time-series-forecasting": "Time series forecasting",
  unknown: "Not listed", mit: "MIT", "apache-2.0": "Apache 2.0", "afl-3.0": "AFL 3.0", "agpl-3.0": "AGPL 3.0",
  "cc-by-4.0": "CC BY 4.0", "cc-by-nc-4.0": "CC BY-NC 4.0", "cc0-1.0": "CC0 1.0", "llama3.2": "Llama 3.2",
  openrail: "OpenRAIL", "openrail++": "OpenRAIL++", "openmdw-1.1": "OpenMDW 1.1",
};
const readable = tag => names[tag] || tag[0].toUpperCase() + tag.slice(1).replaceAll("-", " ");
const measured = new Map([
  ["Kokoro-82M-v1.0-ONNX", "On our Mac: 3,502 ms, about 1,030 MB of memory, 11 errors in 265 words"],
  ["moonshine-tiny-ONNX", "On our Mac: 172 ms, about 600 MB of memory, no word errors in clean speech"],
  ["ormbg-ONNX", "On our Mac: 7,531 ms, about 1,280 MB of memory, 0.999 out of 1 for matching the shape"],
]);
function add(parent, tag, text, name) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (name) el.className = name;
  parent.append(el);
  return el;
}
function render(row) {
  const item = document.createElement("article");
  const link = add(item, "a", "", "row");
  link.href = "https://huggingface.co/onnx-community/" + row.name + "/tree/" + row.revision;
  add(link, "strong", row.name);
  add(link, "span", readable(row.task), "task");
  add(link, "span", readable(row.license), "license");
  const mb = row.bytes / 1e6;
  const size = add(link, "span", mb.toLocaleString("en-US", { maximumFractionDigits: mb < 10 ? 1 : 0 }) + " MB", "size");
  // Many exports keep their weights beside a tiny graph file.
  if (mb < 1) add(size, "small", "Weights may be extra");
  add(link, "code", row.file.replace("onnx/", ""));
  if (measured.has(row.name)) add(item, "a", measured.get(row.name), "measured").href = "/local-model-benchmarks.html";
  return item;
}
function offer(text, action) {
  button.hidden = !text;
  button.textContent = text;
  button.onclick = action;
}
async function load() {
  const response = await fetch("/local-models.json");
  if (!response.ok) throw Error("Model list unavailable");
  const rows = await response.json();
  const params = new URLSearchParams(location.search);
  for (const [select, field] of [[task, "task"], [license, "license"]]) {
    const values = [...new Set(rows.map(row => row[field]))];
    const options = values.map(value => new Option(readable(value), value));
    select.append(...options.sort((a, b) => a.text.localeCompare(b.text)));
    if (values.includes(params.get(field))) select.value = params.get(field);
  }
  const entries = rows.map(row => ({
    row, item: render(row),
    key: [row.name, row.task, row.license, readable(row.task), readable(row.license)].join(" ").toLowerCase(),
  }));
  let limit = BATCH;
  function show() {
    const q = search.value.trim().toLowerCase();
    const matches = entries.filter(({ row, key }) => (!task.value || task.value === row.task) &&
      (!license.value || license.value === row.license) && key.includes(q));
    const visible = new Set(matches.slice(0, limit));
    for (const entry of entries) entry.item.hidden = !visible.has(entry);
    columns.hidden = !matches.length;
    output.textContent = !matches.length ? "No matches. Try a shorter name or clear the filters."
      : (matches.length < rows.length ? matches.length + " of " : "") + rows.length + " models";
    if (!matches.length) offer("Clear search and filters", () => {
      search.value = task.value = license.value = "";
      filter();
      search.focus();
    });
    else offer(matches.length > limit && "Show more models", () => {
      const next = matches[limit].item;
      limit += BATCH;
      show();
      next.querySelector("a").focus({ preventScroll: true });
    });
  }
  function filter() {
    limit = BATCH;
    // Only the two menus go in the address. Search words stay on the page.
    const url = new URL(location);
    for (const [select, field] of [[task, "task"], [license, "license"]]) {
      if (select.value) url.searchParams.set(field, select.value); else url.searchParams.delete(field);
    }
    if (url.href !== location.href) history.replaceState(history.state, "", url);
    show();
  }
  results.replaceChildren(...entries.map(entry => entry.item));
  document.querySelector("form").addEventListener("input", filter);
  show();
}
function start() {
  results.ariaBusy = "true";
  columns.hidden = false;
  output.textContent = "Loading models…";
  offer("");
  load().catch(() => {
    columns.hidden = true;
    output.textContent = "The model list did not load. Check your connection, then load it again.";
    offer("Load the list again", start);
  }).finally(() => { results.ariaBusy = "false"; });
}
document.querySelector("form").addEventListener("submit", event => event.preventDefault());
start();
