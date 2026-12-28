const search = document.querySelector("input");
const task = document.querySelector("#job");
const license = document.querySelector("#license");
const output = document.querySelector("output");
const results = document.querySelector("section");
const measured = new Map([
  ["Kokoro-82M-v1.0-ONNX", "3,502 ms · 981 MiB · 11 errors in 265 words"],
  ["moonshine-tiny-ONNX", "172 ms · 575 MiB · 0% clean speech word error"],
  ["ormbg-ONNX", "7,531 ms · 1,225 MiB · 0.999 overlap"],
]);
function add(parent, tag, text, href) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (href) el.href = href;
  parent.append(el);
  return el;
}
function render(row) {
  const url = "https://huggingface.co/onnx-community/" + row.name;
  const item = document.createElement("article");
  const title = add(item, "div", "");
  add(add(title, "strong", ""), "a", row.name, url + "/tree/" + row.revision);
  add(title, "small", [row.task, row.license, row.transformers && "Transformers.js"].filter(Boolean).join(" · "));
  if (measured.has(row.name)) add(add(title, "small", ""), "a", measured.get(row.name), "/local-model-benchmarks.html");
  const file = add(item, "div", "");
  add(file, "a", (row.bytes / 1e6).toFixed(2) + " MB", url + "/blob/" + row.revision + "/" + row.file);
  add(file, "small", row.file);
  return item;
}
async function load() {
  const response = await fetch("/local-models.json");
  if (!response.ok) throw Error("Model list unavailable");
  const rows = await response.json();
  for (const [select, field] of [[task,"task"], [license,"license"]]) {
    for (const value of [...new Set(rows.map(row => row[field]))].sort()) select.add(new Option(value, value));
  }
  // Keep the full list searchable with Find, and reuse its links as filters change.
  const entries = rows.map(row => ({
    row, item: render(row), key: [row.name, row.task, row.license].join(" ").toLowerCase(),
  }));
  results.replaceChildren(...entries.map(entry => entry.item));
  function filter() {
    const q = search.value.trim().toLowerCase();
    let matches = 0;
    for (const { row, item, key } of entries) {
      const show = (!task.value || task.value === row.task) &&
        (!license.value || license.value === row.license) && key.includes(q);
      if (item.hidden === show) item.hidden = !show;
      if (show) matches++;
    }
    output.textContent = matches ? matches + " of " + rows.length + " models" : "No matches. Try a shorter name or clear a filter.";
  }
  document.querySelector("form").addEventListener("input", filter);
  filter();
}
document.querySelector("form").addEventListener("submit", event => event.preventDefault());
load().catch(() => { output.textContent = "Could not load models. Reload to try again."; });
