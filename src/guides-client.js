// Client guide updater for tool switches on the website. Fetches only the
// switched-to tool's pre-rendered guide JSON so /guides.js stays O(1) as the
// catalog grows. The initial route's guide is always server-rendered.
const ORIGIN_TOKEN = "__TOOLDRAWER_ORIGIN__";
const cache = new Map();

export async function updateGuide(guide, id, name) {
  const canonical = document.querySelector('link[rel="canonical"]');
  const origin = new URL(canonical.href).origin;
  let data = cache.get(id);
  if (!data) {
    const res = await fetch(`__GUIDE_DATA_BASE__${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error("Guide load failed");
    data = await res.json();
    cache.set(id, data);
  }
  const url = origin + data.path;
  const image = origin + data.imagePath;
  const jsonOrigin = JSON.stringify(origin).slice(1, -1);
  guide.hidden = false;
  document.title = data.title;
  canonical.href = url;
  // Task pages have no Markdown twin of their own.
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
  guide.innerHTML = data.html;
  guide.dataset.tool = id;
}
