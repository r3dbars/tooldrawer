import { startMetrics, metric } from "./metrics.js";
import { initCatalog } from "./catalog.js";
import { initShowcase } from "./showcase.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { selectForCopy } from "../connectors.js";
import { takeAudio } from "./handoff.js";
import { intentFor, fallbackTools } from "../tools/intent.js";
import { classifyIntent } from "../tools/intent-category.js";

(function () {
  "use strict";
  startMetrics("home");
  document.addEventListener("click", e => {
    const card = e.target.closest("[data-tool-card]");
    if (card?.dataset.status === "live") {
      // Rank of the first pick after a search: 1-based among visible cards.
      var data = {tool:card.dataset.tool};
      if (pickRank && search?.value.trim() && !card.hidden) {
        var rank = all("a[data-tool-card]:not([hidden])").indexOf(card) + 1;
        if (Number.isInteger(rank) && rank > 0 && rank <= 1000) data.rank = rank;
        pickRank = false;
      }
      metric("action_taken", "tool_card", data);
    }
    else if (e.target.closest(".skip")) metric("action_taken","tour_skip");
    else if (e.target.closest("[data-deeplink]")) metric("action_taken","install_open",{target:e.target.closest("[data-deeplink]").dataset.deeplink});
  });
  void takeAudio().catch(() => {});
  var doc = document;
  var root = doc.documentElement;
  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  function byId(id) { return doc.getElementById(id); }
  function all(sel, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(sel)); }
  function closest(el, sel) { return el && el.closest ? el.closest(sel) : null; }

  const { finishTour, stopDemo } = initShowcase();
  initCatalog();
  var help = byId("how");
  all("[data-how]").forEach(function (link) {
    link.addEventListener("click", function (e) {
      e.preventDefault();
      stopDemo();
      help.showModal();
    });
  });
  help.addEventListener("click", function (e) {
    if (e.target !== help) return;
    var box = help.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) help.close();
  });
  function showHelp() {
    if (["#how", "#explainer"].includes(location.hash) && !help.open) help.showModal();
  }
  window.addEventListener("hashchange", showHelp);
  showHelp();

  /* Toast */
  var toastEl = byId("toast");
  var toastTimer = 0;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2400);
  }

  /* Copy buttons */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) return await navigator.clipboard.writeText(text);
    } catch (e) { /* Try the selection fallback before asking for a manual copy. */ }
    var active = doc.activeElement;
    var ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    try {
      ta.select();
      if (!doc.execCommand("copy")) throw new Error("copy failed");
    } finally {
      doc.body.removeChild(ta);
      if (active && active.focus) active.focus({ preventScroll: true });
    }
  }
  function flash(btn) {
    var label = btn.querySelector("[data-label]") || btn;
    if (!btn.hasAttribute("data-orig")) btn.setAttribute("data-orig", label.textContent);
    label.textContent = "Copied";
    btn.classList.add("copied");
    clearTimeout(btn._tdTimer);
    btn._tdTimer = setTimeout(function () {
      label.textContent = btn.getAttribute("data-orig");
      btn.classList.remove("copied");
    }, 1600);
  }

  /* Add Everywhere modal */
  var modal = byId("addModal");
  var sheet = modal ? modal.querySelector(".sheet") : null;
  var lastFocus = null;
  var closeTimer = 0;
  const title = byId("addTitle");
  const chooser = sheet.querySelector(".hosts");
  const back = sheet.querySelector(".choose-again");
  const promptCard = sheet.querySelector(".first-prompt");
  const copyPrompt = promptCard.querySelector("button");
  const firstPrompt = promptCard.querySelector("blockquote");
  const defaultPrompt = firstPrompt.textContent;
  function chooseApp() {
    sheet.dataset.view = "choose";
    title.textContent = "Where do you chat?";
    sheet.scrollTop = 0;
    if (!modal.hidden) chooser.querySelector("button").focus({ preventScroll: true });
  }
  back.onclick = chooseApp;
  for (const choice of chooser.querySelectorAll("button")) {
    choice.onclick = () => {
      const host = choice.dataset.setup;
      sheet.dataset.view = host;
      setHost(host);
      byId("copyHelp").hidden = true;
      title.textContent = host === "agents" ? "Other apps" : "Add to " + choice.dataset.app;
      promptCard.querySelector("h3").textContent = host === "agents" ? "Try it in your chat" : "Try it in " + choice.dataset.app;
      promptCard.querySelector("p").hidden = host !== "chatgpt";
      promptCard.querySelector(".copy-help").hidden = true;
      clearTimeout(copyPrompt._tdTimer);
      copyPrompt.classList.remove("copied");
      copyPrompt.textContent = "Copy prompt";
      sheet.scrollTop = 0;
      back.focus({ preventScroll: true });
    };
  }
  copyPrompt.onclick = async () => {
    const manual = promptCard.querySelector(".copy-help");
    try {
      await copyText(firstPrompt.textContent);
      metric("action_taken", "copied", {target:"prompt"});
      manual.hidden = true;
      flash(copyPrompt);
    } catch {
      metric("action_taken", "copy_failed", {target:"prompt"});
      manual.hidden = false;
      if (!modal.hidden) selectForCopy(firstPrompt);
    }
  };
  var background = all("body > header, body > main, body > footer");
  function focusables() {
    if (!sheet) return [];
    return all('summary, a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])', sheet).filter(function (el) {
      return el.tabIndex >= 0 && !closest(el, "[hidden],details:not([open]) :not(summary)") && el.getClientRects().length > 0;
    });
  }
  function openModal(opener) {
    if (!modal) return;
    metric("action_taken", "setup");
    clearTimeout(closeTimer);
    stopDemo();
    firstPrompt.textContent = opener?.closest("#connect, #edit-demo, #how")
      ? "Open ToolDrawer Edit by Words. I want to cut a few words from a recording."
      : defaultPrompt;
    if (help.open) help.close();
    // WebKit does not focus buttons on a pointer click. Remember the
    // actual trigger, unless its parent dialog closed during the handoff.
    if (!modal.classList.contains("is-open")) {
      lastFocus = opener && !opener.closest("dialog") ? opener : doc.activeElement;
    }
    modal.hidden = false;
    modal.inert = false;
    background.forEach(function (el) { el.inert = true; });
    sheet.scrollTop = 0;
    root.classList.add("modal-open");
    void modal.offsetWidth;
    modal.classList.add("is-open");
    var first = sheet.dataset.view ? chooser.querySelector("button") : sheet.querySelector("[data-host][aria-selected=true]");
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }
  }
  function closeModal() {
    if (!modal || modal.hidden) return;
    modal.classList.remove("is-open");
    modal.inert = true;
    background.forEach(function (el) { el.inert = false; });
    root.classList.remove("modal-open");
    closeTimer = setTimeout(function () { modal.hidden = true; }, reduce ? 0 : 280);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
    if (addHash.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }

  var addHash = /^#add(?:-(claude|chatgpt|agents|code))?$/;
  function syncAddHash() {
    var match = addHash.exec(location.hash);
    if (!match) {
      if (modal.classList.contains("is-open")) closeModal();
      return;
    }
    delete sheet.dataset.view;
    title.textContent = "Add ToolDrawer via MCP";
    if (match[1]) setHost(match[1]);
    openModal();
  }
  var tabs = all("[data-host]");
  function setHost(host, focus) {
    metric("action_taken", "setup_host", { target: host });
    tabs.forEach(function (t) {
      var on = t.getAttribute("data-host") === host;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    all("[data-panel]").forEach(function (p) { p.hidden = p.getAttribute("data-panel") !== host; });
    if (addHash.test(location.hash)) history.replaceState(null, "", "#add-" + host);
  }
  sheet.querySelector("[data-switch-chatgpt]").addEventListener("click", function () {
    if (sheet.dataset.view) chooser.querySelector('[data-setup="chatgpt"]').click();
    else setHost("chatgpt", true);
    sheet.scrollTop = 0;
  });
  sheet.querySelector("[data-all-code]").onclick = () => {
    delete sheet.dataset.view;
    title.textContent = "Add ToolDrawer via MCP";
    setHost("code", true);
    sheet.scrollTop = 0;
  };
  tabs.forEach(function (t, i) {
    t.addEventListener("click", function () { setHost(t.getAttribute("data-host")); });
    t.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      var next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      setHost(next.getAttribute("data-host"), true);
    });
  });

  doc.addEventListener("click", function (e) {
    const snippet = closest(e.target, "[data-snippet]");
    if (snippet) {
      const manual = snippet.closest("[data-panel]").querySelector("[data-manual]");
      const value = snippet.dataset.snippet;
      copyText(value).then(() => {
        metric("action_taken", "copied", {target:"snippet"});
        manual.hidden = true;
        flash(snippet);
      }, () => {
        metric("action_taken", "copy_failed", {target:"snippet"});
        const field = manual.querySelector(".manual-value");
        field.textContent = value;
        manual.hidden = false;
        if (!modal.hidden) selectForCopy(field);
      });
      return;
    }
    if (closest(e.target, "[data-web-drawer]")) {
      e.preventDefault();
      closeModal();
      location.hash = "drawer";
      byId("toolSearch").focus({ preventScroll: true });
      return;
    }
    // Keep the link's native navigation in the original click gesture.
    const opening = closest(e.target, "[data-copy-on-open]");
    var copyBtn = closest(e.target, "[data-copy]");
    if (opening && !byId("copyHelp").hidden) return;
    if (opening) copyBtn = sheet.querySelector('[data-copy="mcp"]');
    if (copyBtn) {
      if (!opening) e.preventDefault();
      var key = copyBtn.getAttribute("data-copy");
      var source = sheet.querySelector(key === "mcp" ? "[data-mcp-text]" : '[data-cli-text="' + key + '"]');
      var text = source && source.textContent;
      if (!text) return;
      copyText(text).then(function () {
        metric("action_taken","copied",{target:key});
        flash(copyBtn);
        if (key === "mcp") byId("copyHelp").hidden = true;
      }, function () {
        metric("action_taken","copy_failed",{target:key});
        if (key !== "mcp") return toast("Copy did not work here. Select the text and copy it by hand.");
        byId("copyHelp").hidden = false;
        if (!modal.hidden) selectForCopy(source);
      });
      return;
    }
    const opener = closest(e.target, "[data-open-add]");
    if (opener) {
      e.preventDefault();
      chooseApp();
      openModal(opener);
      return;
    }
    if (modal && !modal.hidden && closest(e.target, "[data-close]")) { e.preventDefault(); closeModal(); }
  });

  /* Drawer search and filters */
  var cards = all("[data-tool-card]");
  var search = byId("toolSearch");
  var clear = byId("clearSearch");
  var pills = all("[data-filter]");
  var liveGroup = byId("liveGroup");
  var soonGroup = byId("soonGroup");
  var emptyEl = byId("drawerEmpty");
  var emptyQ = byId("emptyQuery");
  var soonCount = byId("soonCount");
  var statusEl = byId("drawerStatus");
  var state = { cat: "all" };
  var pickRank = false;
  function apply() {
    pickRank = true;
    clear.hidden = !search.value;
    var query = search.value.trim();
    var q = query.toLowerCase();
    var tokens = q ? q.split(/\s+/) : [];
    var intent = workflowIntent(q) || intentFor(q);
    var live = 0, soon = 0;
    cards.forEach(function (card) {
      var hay = card.getAttribute("data-search") || "";
      var okCat = state.cat === "all" || card.getAttribute("data-cat") === state.cat;
      var okQ = card.dataset.tool === intent || tokens.every(function (t) { return hay.indexOf(t) !== -1; });
      var show = okCat && okQ;
      card.hidden = !show;
      if (show) { if (card.getAttribute("data-status") === "live") live++; else soon++; }
    });
    // Preserve explicit filters and literal matches. Only suggest tools if
    // the search would otherwise leave the visitor with nothing to open.
    var guesses = live || soon || state.cat !== "all" ? [] : fallbackTools(q);
    var hint = byId("suggestionLabel");
    hint.hidden = !guesses.length;
    // Put the matching task first (e.g. Cutout before Clean Audio for
    // “remove background”). Keep other literal matches and the original tab order on reset.
    var priority = guesses.length ? guesses : intent && live > 1 ? [intent] : [];
    if (priority.length || liveGroup.dataset.ranked) {
      var ordered = cards.filter(function (card) { return card.dataset.status === "live"; });
      if (priority.length) {
        var rank = function (card) {
          var index = priority.indexOf(card.dataset.tool);
          return index < 0 ? Infinity : index;
        };
        ordered.sort(function (a, b) { return rank(a) - rank(b); });
      }
      if (guesses.length) {
        ordered.forEach(function (card) { card.hidden = !guesses.includes(card.dataset.tool); });
        live = guesses.length;
      }
      liveGroup.append.apply(liveGroup, ordered);
      liveGroup.dataset.ranked = priority.length ? "1" : "";
    }
    if (liveGroup) liveGroup.hidden = live === 0;
    if (soonGroup) soonGroup.hidden = soon === 0;
    if (emptyEl) emptyEl.hidden = live + soon > 0;
    if (emptyQ) emptyQ.textContent = query ? "\u201c" + query + "\u201d" : "that";
    soonCount.textContent = soon;
    soonGroup.open = !!q || state.cat !== "all";
    if (statusEl) {
      var filtered = q || state.cat !== "all";
      statusEl.textContent = guesses.length ? live + " suggested tools" : filtered ? live + " available now" + (soon ? ", " + soon + " in the works" : "") : "";
    }
  }
  if (search) {
    function clearQuery() {
      search.value = "";
      apply();
      search.focus();
    }
    clear.addEventListener("click", clearQuery);
    // An early tap during the long scroll from Tools can leave results below the screen.
    search.addEventListener("focus", () => {
      const top = search.getBoundingClientRect().top;
      if (top < 80 || top > innerHeight * .45)
        search.scrollIntoView({ behavior: "instant" });
    });
    search.addEventListener("input", apply);
    search.addEventListener("change", () => {
      if (!search.value.trim()) return;
      const matches = all("a[data-tool-card]:not([hidden])").length;
      metric("action_taken", matches ? "search_hit" : "search_empty", {matches, intent: classifyIntent(search.value)});
    });
    window.addEventListener("pageshow", function () { if (search.value || !clear.hidden) apply(); });
    search.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) {
        var hits = all("a[data-tool-card]:not([hidden])");
        var exact = hits.find(function (card) { return card.dataset.tool === search.value.trim().toLowerCase(); });
        if (exact) exact.click();
        else if (hits.length === 1) hits[0].click();
        else { search.blur(); search.scrollIntoView(); }
      }
      if (e.key === "Escape" && search.value) { e.preventDefault(); clearQuery(); }
    });
  }
  pills.forEach(function (p) {
    p.addEventListener("keydown", function (e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      var index = pills.indexOf(p);
      if (e.key === "ArrowLeft") index--;
      else if (e.key === "ArrowRight") index++;
      else if (e.key === "Home") index = 0;
      else if (e.key === "End") index = pills.length - 1;
      else return;
      e.preventDefault();
      var next = pills[(index + pills.length) % pills.length];
      next.focus();
      next.click();
    });
    p.addEventListener("click", function () {
      state.cat = p.getAttribute("data-filter");
      pills.forEach(function (o) { o.setAttribute("aria-pressed", o === p ? "true" : "false"); });
      apply();
    });
  });

  var isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "");
  if (!isMac) all("[data-kbd]").forEach(function (el) { el.textContent = "Ctrl K"; });
  function isTyping(el) {
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  }
  function focusSearch() {
    if (root.dataset.arrival) finishTour();
    search.focus();
    search.select();
  }
  byId("resetSearch").addEventListener("click", function () {
    search.value = "";
    pills[0].click();
    focusSearch();
  });

  doc.addEventListener("keydown", function (e) {
    if (doc.querySelector("dialog[open]")) return;
    if (modal && modal.classList.contains("is-open")) {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
      if (e.key === "Tab") {
        var f = focusables();
        if (!f.length) return;
        // Some browsers skip links and buttons in their default Tab order.
        // Keep every visible setup action reachable inside the open sheet.
        e.preventDefault();
        const current = f.indexOf(doc.activeElement);
        const next = current === -1 ? 0 : (current + (e.shiftKey ? -1 : 1) + f.length) % f.length;
        f[next].focus();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "k" || e.key === "K")) { e.preventDefault(); focusSearch(); return; }
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !isTyping(e.target)) { e.preventDefault(); focusSearch(); }
  });

  /* Drop an audio file anywhere to jump into Transcribe.
     The file is parked in this browser (IndexedDB "tooldrawer-handoff", store "files", key "audio")
     and a matching one-time token lets Transcribe pick it up. Nothing is uploaded. */
  var AUDIO_EXT = /\.(mp3|m4a|wav|ogg|oga|opus|webm|mp4|aac|flac|mov|caf|aiff?)$/i;
  function hasFiles(e) {
    var dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    for (var i = 0; i < dt.types.length; i++) if (dt.types[i] === "Files") return true;
    return false;
  }
  function isAudio(f) { return /^(audio|video)\//.test(f.type || "") || AUDIO_EXT.test(f.name || ""); }
  function stash(file) {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error("no idb")); return; }
      var token = crypto.randomUUID();
      var expired = false, tx;
      var timer = setTimeout(function () {
        expired = true;
        try { if (tx) tx.abort(); } catch (err) {}
        reject(new Error("Storage timed out"));
      }, 30000);
      var req = indexedDB.open("tooldrawer-handoff", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("files"); };
      req.onerror = function () { clearTimeout(timer); reject(req.error); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          if (expired) { db.close(); return; }
          tx = db.transaction("files", "readwrite");
          tx.objectStore("files").put({ token: token, file: file, name: file.name, type: file.type, savedAt: Date.now() }, "audio");
          tx.oncomplete = function () { clearTimeout(timer); db.close(); resolve(token); };
          tx.onabort = function () { clearTimeout(timer); db.close(); reject(tx.error); };
        } catch (err) { clearTimeout(timer); db.close(); reject(err); }
      };
    });
  }
  var dragDepth = 0;
  function endDrag() { dragDepth = 0; root.classList.remove("is-dragging"); }
  window.addEventListener("dragenter", function (e) {
    if (!hasFiles(e) || (modal && !modal.hidden)) return;
    dragDepth++;
    root.classList.add("is-dragging");
  });
  window.addEventListener("dragleave", function (e) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) root.classList.remove("is-dragging");
  });
  window.addEventListener("dragover", function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("drop", function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    endDrag();
    if (modal && !modal.hidden) return;
    var files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
    var file = files.filter(isAudio)[0];
    if (!file) { toast("That one is not audio. Try an MP3, M4A, WAV, or a video clip."); return; }
    toast("Opening Transcribe with " + file.name);
    stash(file).then(function (token) {
      location.href = "/transcribe#handoff=" + token;
    }, function () {
      toast("Could not open that file here. Open Transcribe and choose the file directly.");
    });
  });
  window.addEventListener("blur", endDrag);

  window.addEventListener("hashchange", syncAddHash);
  syncAddHash();
})();
