import { boot } from "./app.js";
import { pageData, renderGuide } from "../guides.js";

// In-page switches preserve unsaved work. Keep share metadata, structured
// data and the visible instructions in sync without a navigation or fetch.
function syncPage(id) {
  const guide = document.getElementById("tool-guide");
  if (!guide || guide.dataset.tool === id) return;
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

boot(null, syncPage);
