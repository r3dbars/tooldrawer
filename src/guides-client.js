// A late response can populate the cache, but only the current page may use it.
const ORIGIN_TOKEN = "__TOOLDRAWER_ORIGIN__";
const cache = new Map();

export async function loadGuide(id) {
  let data = cache.get(id);
  if (!data) {
    const res = await fetch(`__GUIDE_DATA_BASE__${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error("Guide load failed");
    data = await res.json();
    cache.set(id, data);
  }
  return data;
}

export function updateHead(data, name) {
  const canonical = document.querySelector('link[rel="canonical"]');
  const origin = new URL(canonical.href).origin;
  const url = origin + data.path;
  const image = origin + data.imagePath;
  const jsonOrigin = JSON.stringify(origin).slice(1, -1);
  document.title = data.title;
  canonical.href = url;
  const markdown = document.querySelector('link[type="text/markdown"]');
  if (markdown) markdown.href = url + ".md";
  document.querySelector('meta[name="description"]').content = data.description;
  for (const [key, value] of [
    ["title", data.title],
    ["description", data.description],
    ["url", url],
    ["image", image],
    ["image:alt", "ToolDrawer " + name + " icon"],
  ]) {
    document.querySelector('meta[property="og:' + key + '"]').content = value;
  }
  document.querySelector('script[type="application/ld+json"]').textContent =
    data.schema.replaceAll(ORIGIN_TOKEN, jsonOrigin);
}
