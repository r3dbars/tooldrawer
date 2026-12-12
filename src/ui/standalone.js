import { boot } from "./app.js";
let active;

// The first guide is server-rendered. Fetch other guides only on a switch.
async function syncPage(id) {
  active = id;
  const guide = document.getElementById("tool-guide");
  if (!guide) return;
  guide.hidden = guide.dataset.tool !== id;
  if (!guide.hidden) return;
  const src = "/guides.js?v=__GUIDE_VERSION__";
  const module = await import(src).catch(() => null);
  if (active !== id) return;
  if (!module) {
    document.title = id + " | ToolDrawer";
    return;
  }
  const { pageData, renderGuide } = module;
  guide.hidden = false;
  const canonical = document.querySelector('link[rel="canonical"]');
  const { title, description, url, image, schema } = pageData(id, new URL(canonical.href).origin);
  document.title = title;
  canonical.href = url;
  document.querySelector('link[type="text/markdown"]').href = url + ".md";
  document.querySelector('meta[name="description"]').content = description;
  for (const [key, value] of Object.entries({ title, description, url, image })) {
    document.querySelector('meta[property="og:' + key + '"]').content = value;
  }
  document.querySelector('script[type="application/ld+json"]').textContent = JSON.stringify(schema);
  guide.innerHTML = renderGuide(id);
  guide.dataset.tool = id;
}

boot(null, { syncPage });
