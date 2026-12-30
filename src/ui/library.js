import { metric, offerPanelMetrics, control, reportError } from "../ui/metrics.js";
import { canCompile } from "../tools/capabilities.js";
import { downloadHint } from "../tools/studio.js";
import { startingTools, toolById } from "../tools/registry.js";
import { rankTools } from "../tools/intent.js";
import { classifyIntent } from "../tools/intent-category.js";
import { el, button } from "../tools/controls.js";
import { glyph } from "./components/controls.js";
import { assetBase } from "../tools/asset-base.js";
import { directoryBuild } from "../edition.js";
import { chatRow } from "./chat-limits.js";
import { websiteIcon } from "../website-art.js";
import { listRecent as list, writeRecent as write, remember } from "./recent-tools.js";
export { remember };

// Keep the task and the deliverable together. Other tools already have
// action-oriented blurbs in the shared registry.
const featured = {
  voice: ["Make a voiceover from a script", "English voices, WAV"],
  cutout: ["Remove a photo background", "Transparent PNG"],
  "clean-audio": ["Clean up a noisy recording", "WAV"],
  upscale: ["Enlarge a small photo", "JPG or PNG"],
  transcribe: ["Turn a recording into text", "TXT"],
  "add-captions": ["Put word-by-word captions on a video", "MP4 or WebM"],
  "edit-video": ["Cut words, ums and pauses from a video", "MP4 or WebM"],
  "reframe-video": ["Make a wide video vertical", "MP4 or WebM"],
  "find-moments": ["Search a video for scenes or highlights", "MP4 clips or JSON"],
  "identify-speakers": ["Label who spoke when in a recording", "JSON, SRT, VTT or TXT"],
  "remove-music": ["Separate voice from background music", "Stereo WAV"],
};

export function library(panel, choose, copy, capabilities, clearDownloads, modelReady, chatLimits) {
  panel.className = "library";
  const search = el("input");
  search.type = "search";
  search.placeholder = startingTools.length === 1 ? "Search tools" : "Search all " + startingTools.length + " tools";
  search.setAttribute("aria-label", "Search ToolDrawer");
  const clearSearch = button("", () => {
    control("library.search_clear");
    search.value = "";
    draw();
    search.focus({ preventScroll: true });
  });
  clearSearch.className = "dr-clear";
  clearSearch.setAttribute("aria-label", "Clear search");
  clearSearch.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const searchBox = el("div", "lib-search");
  searchBox.append(search, clearSearch);
  const filters = el("div", "lib-filters");
  const results = el("div", "lib-results");
  const markMore = () => {
    results.className = results.scrollTop + results.clientHeight < results.scrollHeight - 2 ? "lib-results more" : "lib-results";
  };
  results.onscroll = markMore;
  const privacy = el("p", "", "Choose files here to process them on your device.");
  if (!canCompile()) privacy.textContent = "This view blocks some local models. If a tool cannot run here, open it in your browser.";
  const status = el("span", "sr-only");
  status.setAttribute("role", "status");
  let filter = "All", found;
  let iconReported = false;
  for (const label of ["All", "Favorites", "Recent"]) {
    const tab = button(label, () => {
      if (filter !== label) search.value = "";
      metric("action_taken", "library_filter", {target:label.toLowerCase()});
      control("library.filter_" + label.toLowerCase());
      filter = label;
      draw();
    });
    filters.append(tab);
  }
  function draw() {
    for (const tab of filters.children) tab.setAttribute("aria-pressed", String(tab.textContent === filter));
    const q = search.value.trim();
    clearSearch.hidden = !search.value;
    const listed = filter === "All" ? startingTools : list(filter.toLowerCase()).map(toolById);
    const { tools, message } = found = rankTools(q, listed);
    results.replaceChildren();
    const limits = chatLimits?.();
    if (limits?.grok) privacy.textContent = "Text to Speech and Speech to Text work in this chat. Use the other tools at tooldrawer.app in your browser.";
    function section(name, rows) {
      if (!rows.length) return;
      if (name) results.append(el("h3", "", name));
      for (const tool of rows) {
        const row = el("div", "lib-row");
        const open = button("", () => {
          // Rank of the first pick after a search: 1-based among listed rows.
          if (pickRank && search.value.trim()) {
            const rank = [...results.querySelectorAll(".lib-open")].indexOf(open) + 1;
            if (Number.isInteger(rank) && rank > 0 && rank <= 1000) metric("action_taken", "tool_card", {tool:tool.id, rank});
            pickRank = false;
          }
          // Position among listed rows and how many were listed. Never the query.
          const rows = [...results.querySelectorAll(".lib-open")];
          control("library.open_tool", {tool:tool.id, index:rows.indexOf(open) + 1, count:rows.length});
          choose(tool.id);
        });
        open.className = "lib-open";
        open.dataset.tool = tool.id;
        const image = el("img");
        image.alt = "";
        image.loading = "lazy";
        image.decoding = "async";
        // Same flat icon set as the website; chat hosts load it from the site origin.
        image.src = assetBase + websiteIcon(tool.id);
        image.onerror = () => {
          image.hidden = true;
          // An event carries no error object. One report per library: a blocked
          // asset origin fails every icon at once.
          if (!iconReported) reportError("network", new Error("Tool icon failed to load"), {tool:tool.id, err_site:"tool_icon"});
          iconReported = true;
        };
        const label = el("span");
        const [task, output] = featured[tool.id] || [tool.blurb];
        const here = chatRow(tool.id, limits);
        const facts = el("small", "lib-facts"), made = here.output || output;
        facts.append(el("span", "", tool.label), " ");
        if (made) facts.append(el("span", "", made));
        label.append(el("strong", "", task), facts);
        const hint = here.blocked ? "Runs on the website" :
          modelReady(tool.id) ? "Model ready on this device" : downloadHint({ size: here.size || tool.size });
        if (hint) label.append(el("small", "lib-size", hint));
        open.append(image, label);
        const star = button("", () => {
          const ids = list("favorites");
          metric("action_taken", ids.includes(tool.id) ? "unfavorite" : "favorite", {tool:tool.id});
          control("library.favorite", {tool:tool.id, on:!ids.includes(tool.id)});
          write("favorites", ids.includes(tool.id) ? ids.filter(id => id !== tool.id) : [...ids, tool.id]);
          const y = results.scrollTop;
          draw();
          results.scrollTop = y;
          markMore();
          (results.querySelector('[data-pin="' + tool.id + '"]') || search).focus({ preventScroll: true });
        });
        star.className = "lib-star";
        star.innerHTML = glyph("m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z");
        star.dataset.pin = tool.id;
        star.setAttribute("aria-label", "Favorite " + tool.label);
        star.setAttribute("aria-pressed", String(list("favorites").includes(tool.id)));
        row.append(open, star);
        results.append(row);
      }
    }
    section(message || (q && "Search results"), tools);
    if (!tools.length) results.append(el("p", "", q ? filter === "Favorites" ? "No favorites match." : "No recent tools match." :
      filter === "Favorites" ? "Select the star next to a tool to keep it here." : "Tools you open will appear here."));
    status.textContent = [message, tools.length === 1 ? "1 tool" : tools.length + " tools"].filter(Boolean).join(" ");
    results.scrollTop = 0;
    markMore();
  }
  let pickRank = false;
  search.oninput = () => { pickRank = true; draw(); };
  search.onchange = () => {
    if (!search.value.trim()) return;
    // A search that got a note is reported as a miss, so unmet demand still shows.
    const matches = found.message ? 0 : found.matched;
    metric("action_taken", matches ? "search_hit" : "search_empty", {matches, intent: classifyIntent(search.value)});
    // Length and result count only, never the words.
    control("library.search", {chars:search.value.trim().length, count:matches});
  };
  search.onkeydown = e => {
    if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    if (!found.message && found.matched) results.querySelector(".lib-open")?.click();
  };
  const settings = el("details");
  const details = el("pre");
  const report = button("Copy diagnostics", async () => {
    const copied = !!await copy(details.textContent);
    control("library.copy_diagnostics", {on:copied});
    report.textContent = copied ? "Copied" : "Select the text above to copy";
  });
  const clear = button("Clear recent tools", () => { write("recent", []); metric("action_taken", "recent_clear"); control("library.recent_clear"); draw(); });
  const storage = el("div");
  storage.setAttribute("role", "status");
  const remove = button("Clear downloads", async () => {
    control("library.clear_downloads");
    const message = await clearDownloads(remove);
    if (message) storage.textContent = message;
    draw();
  });
  settings.append(el("summary", "", "Device & privacy"),
    el("p", "", "Favorites and recent tools save only which tools you picked. Models download on first use." +
      (directoryBuild ? "" : " Clearing downloads also discards unsaved Text to Speech audio.")),
    clear, remove, storage, details, report);
  offerPanelMetrics(settings);
  settings.ontoggle = () => {
    control("library.settings", {on:settings.open});
    if (settings.open) {
      details.textContent = capabilities();
      storage.textContent = "";
      navigator.storage?.estimate?.().then(({ usage }) => {
        if (!storage.textContent && Number.isFinite(usage)) storage.textContent = "Site storage: " + +(usage / 1e6).toFixed(1) + " MB";
      }).catch(err => reportError("storage", err, { err_site: "storage_estimate" }));
      report.textContent = "Copy diagnostics";
    }
  };
  panel.append(privacy, searchBox, filters, results, status, settings);
  return { onActivate() {
    search.value = "";
    filter = "All";
    draw();
  } };
}
