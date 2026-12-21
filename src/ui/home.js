import { copySetupText } from "./setup-copy.js";
import { initPreviews } from "./card-previews.js";
import { startMetrics, metric, control, reportError } from "./metrics.js";
import { websiteApps, exactApp } from "../website.js";
import { initCatalog } from "./catalog.js";
import { initShowcase } from "./showcase.js";
import { workflowIntent } from "../tools/workflow-intent.js";
import { selectForCopy } from "../connectors.js";
import { takeAudio } from "./handoff.js";
import { intentFor, fallbackTools } from "../tools/intent.js";
import { classifyIntent } from "../tools/intent-category.js";

(() => {
  "use strict";
  startMetrics("home");
  void takeAudio().catch(err => reportError("storage", err, { err_site: "file_handoff" }));
  const doc = document;
  const root = doc.documentElement;
  const reduce = !!matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const byId = id => doc.getElementById(id);
  const all = (sel, el = doc) => [...el.querySelectorAll(sel)];
  const closest = (el, sel) => el?.closest?.(sel) || null;
  const hide = (el, v) => { if (el && el.hidden !== v) el.hidden = v; };
  // Fixed labels from src/telemetry/controls/home.js. interaction.js reports a
  // trusted click on a tagged element, so these presses need no explicit call.
  const tag = (el, id) => { if (el && id && !el.dataset.tdControl) el.dataset.tdControl = id; };

  const { finishTour, stopDemo } = initShowcase();
  initCatalog();
  const menu = byId("tool-menu");
  const tools = doc.querySelector('.catalog-links a[href="#drawer"]');
  if (menu.showPopover) {
    tools.setAttribute("aria-controls", menu.id);
    tools.setAttribute("aria-expanded", "false");
    // A pointer press can light-dismiss the popover before the click arrives.
    let closing = false;
    tools.addEventListener("pointerdown", () => { closing = menu.matches(":popover-open"); });
    tools.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (event.detail && closing) {
        menu.hidePopover();
        return;
      }
      const x = tools.getBoundingClientRect().left;
      menu.style.setProperty("--menu-left", Math.max(16, Math.min(innerWidth - 306, x - 16)) + "px");
      menu.togglePopover();
      const open = menu.matches(":popover-open");
      control("home.tools_menu", { on: open });
      if (open) menu.querySelector("a").focus({ preventScroll: true });
    });
    menu.addEventListener("toggle", () => tools.setAttribute("aria-expanded", String(menu.matches(":popover-open"))));
    menu.addEventListener("click", event => {
      const link = event.target.closest("a");
      if (!link) return;
      menu.hidePopover();
      if (link.dataset.direct) metric("action_taken", "tool_card", { tool: link.dataset.direct });
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") tools.focus({ preventScroll: true });
    });
  }
  const help = byId("how");
  for (const link of all("[data-how]")) {
    tag(link, "home.how_open");
    link.addEventListener("click", e => {
      e.preventDefault();
      stopDemo();
      help.showModal();
    });
  }
  help.addEventListener("click", e => {
    if (e.target !== help) return;
    const box = help.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
      control("home.how_dismiss");
      help.close();
    }
  });
  const showHelp = () => {
    if ((location.hash === "#how" || location.hash === "#explainer") && !help.open) help.showModal();
  };
  addEventListener("hashchange", showHelp, { passive: true });
  showHelp();

  /* Toast */
  const toastEl = byId("toast");
  let toastTimer = 0;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2400);
  }

  /* Copy buttons */
  const copyText = text => copySetupText(text, doc.body);
  function flash(btn) {
    const label = btn.querySelector("[data-label]") || btn;
    if (!btn.hasAttribute("data-orig")) btn.setAttribute("data-orig", label.textContent);
    label.textContent = "Copied";
    btn.classList.add("copied");
    clearTimeout(btn._tdTimer);
    btn._tdTimer = setTimeout(() => {
      label.textContent = btn.getAttribute("data-orig");
      btn.classList.remove("copied");
    }, 1600);
  }

  /* Add Everywhere modal */
  const modal = byId("addModal");
  const sheet = modal?.querySelector(".sheet") || null;
  let lastFocus = null;
  let closeTimer = 0;
  const title = byId("addTitle");
  const chooser = sheet.querySelector(".hosts");
  const firstChoice = chooser.querySelector("button");
  const back = sheet.querySelector(".choose-again");
  const promptCard = sheet.querySelector(".first-prompt");
  const promptHeading = promptCard.querySelector("h3");
  const promptNote = promptCard.querySelector("p");
  const promptManual = promptCard.querySelector(".copy-help");
  const copyPrompt = promptCard.querySelector("button");
  const firstPrompt = promptCard.querySelector("blockquote");
  const defaultPrompt = firstPrompt.textContent;
  const copyHelp = byId("copyHelp");
  const mcpCopyBtn = sheet.querySelector('[data-copy="mcp"]');
  const mcpSource = sheet.querySelector("[data-mcp-text]");
  const chatgptChoice = chooser.querySelector('[data-setup="chatgpt"]');
  function chooseApp() {
    sheet.dataset.view = "choose";
    title.textContent = "Where do you chat?";
    sheet.scrollTop = 0;
    if (!modal.hidden) firstChoice.focus({ preventScroll: true });
  }
  tag(back, "home.setup_back");
  back.onclick = chooseApp;
  for (const choice of chooser.querySelectorAll("button")) {
    choice.onclick = () => {
      const { setup: host, app } = choice.dataset;
      sheet.dataset.view = host;
      setHost(host);
      copyHelp.hidden = true;
      title.textContent = host === "agents" ? "Other apps" : "Add to " + app;
      promptHeading.textContent = host === "agents" ? "Try it in your chat" : "Try it in " + app;
      promptNote.hidden = host !== "chatgpt";
      promptManual.hidden = true;
      clearTimeout(copyPrompt._tdTimer);
      copyPrompt.classList.remove("copied");
      copyPrompt.textContent = "Copy prompt";
      sheet.scrollTop = 0;
      back.focus({ preventScroll: true });
    };
  }
  copyPrompt.onclick = async () => {
    try {
      await copyText(firstPrompt.textContent);
      metric("action_taken", "copied", { target: "prompt" });
      promptManual.hidden = true;
      flash(copyPrompt);
    } catch (err) {
      metric("action_taken", "copy_failed", { target: "prompt" });
      reportError("ui", err);
      promptManual.hidden = false;
      if (!modal.hidden) selectForCopy(firstPrompt);
    }
  };
  const background = all("body > header, body > main, body > footer");
  const focusables = () => sheet ? all('summary, a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])', sheet)
    .filter(el => el.tabIndex >= 0 && !closest(el, "[hidden],details:not([open]) :not(summary)") && el.getClientRects().length > 0) : [];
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
    for (const el of background) el.inert = true;
    sheet.scrollTop = 0;
    root.classList.add("modal-open");
    void modal.offsetWidth;
    modal.classList.add("is-open");
    const first = sheet.dataset.view ? firstChoice : sheet.querySelector("[data-host][aria-selected=true]");
    if (first) { try { first.focus({ preventScroll: true }); } catch { first.focus(); } }
  }
  function closeModal() {
    // A second close or a reopen must not leave an older timer to hide the sheet.
    clearTimeout(closeTimer);
    if (!modal || modal.hidden) return;
    modal.classList.remove("is-open");
    modal.inert = true;
    for (const el of background) el.inert = false;
    root.classList.remove("modal-open");
    closeTimer = setTimeout(() => { modal.hidden = true; }, reduce ? 0 : 280);
    if (lastFocus?.focus) { try { lastFocus.focus({ preventScroll: true }); } catch {} }
    if (addHash.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }

  const addHash = /^#add(?:-(claude|chatgpt|agents|code))?$/;
  function syncAddHash() {
    const match = addHash.exec(location.hash);
    if (!match) {
      if (modal.classList.contains("is-open")) closeModal();
      return;
    }
    delete sheet.dataset.view;
    title.textContent = "Add ToolDrawer via MCP";
    if (match[1]) setHost(match[1]);
    openModal();
  }
  const tabs = all("[data-host]");
  const tabHosts = tabs.map(t => t.getAttribute("data-host"));
  const panels = all("[data-panel]").map(el => [el, el.getAttribute("data-panel")]);
  function setHost(host, focus) {
    metric("action_taken", "setup_host", { target: host });
    for (let i = 0; i < tabs.length; i++) {
      const t = tabs[i], on = tabHosts[i] === host;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    }
    for (const [el, h] of panels) hide(el, h !== host);
    if (addHash.test(location.hash)) history.replaceState(null, "", "#add-" + host);
  }
  sheet.querySelector("[data-switch-chatgpt]").addEventListener("click", () => {
    if (sheet.dataset.view) chatgptChoice.click();
    else setHost("chatgpt", true);
    sheet.scrollTop = 0;
  });
  sheet.querySelector("[data-all-code]").onclick = () => {
    delete sheet.dataset.view;
    title.textContent = "Add ToolDrawer via MCP";
    setHost("code", true);
    sheet.scrollTop = 0;
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => setHost(tabHosts[i]));
    t.addEventListener("keydown", e => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      setHost(tabHosts[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length], true);
    });
  });

  doc.addEventListener("click", e => {
    const card = closest(e.target, "[data-tool-card]");
    if (card) {
      const info = cardByEl.get(card);
      if (info) {
        // Rank of the first pick after a search: 1-based among visible cards.
        const data = { tool: info.tool };
        if (pickRank && search?.value.trim() && !card.hidden) {
          let rank = 0;
          for (let r = 0; r < liveOrder.length; r++) {
            if (!liveOrder[r].el.hidden && ++rank && liveOrder[r].el === card) {
              if (rank <= 1000) data.rank = rank;
              break;
            }
          }
          pickRank = false;
        }
        metric("action_taken", "tool_card", data);
      }
      return;
    }
    if (closest(e.target, ".skip")) { metric("action_taken", "tour_skip"); return; }
    const deeplink = closest(e.target, "[data-deeplink]");
    if (deeplink) { metric("action_taken", "install_open", { target: deeplink.dataset.deeplink }); return; }
    const snippet = closest(e.target, "[data-snippet]");
    if (snippet) {
      const manual = snippet.closest("[data-panel]").querySelector("[data-manual]");
      const value = snippet.dataset.snippet;
      copyText(value).then(() => {
        metric("action_taken", "copied", { target: "snippet" });
        manual.hidden = true;
        flash(snippet);
      }, err => {
        metric("action_taken", "copy_failed", { target: "snippet" });
        reportError("ui", err);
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
      search.focus({ preventScroll: true });
      return;
    }
    // Keep the link's native navigation in the original click gesture.
    const opening = closest(e.target, "[data-copy-on-open]");
    let copyBtn = closest(e.target, "[data-copy]");
    if (opening && !copyHelp.hidden) return;
    if (opening) copyBtn = mcpCopyBtn;
    if (copyBtn) {
      if (!opening) e.preventDefault();
      const key = copyBtn.getAttribute("data-copy");
      const source = key === "mcp" ? mcpSource : sheet.querySelector('[data-cli-text="' + key + '"]');
      const text = source?.textContent;
      if (!text) return;
      copyText(text).then(() => {
        metric("action_taken", "copied", { target: key });
        flash(copyBtn);
        if (key === "mcp") copyHelp.hidden = true;
      }, err => {
        metric("action_taken", "copy_failed", { target: key });
        reportError("ui", err);
        if (key !== "mcp") return toast("Copy did not work here. Select the text and copy it by hand.");
        copyHelp.hidden = false;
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
    if (modal && !modal.hidden && closest(e.target, "[data-close]")) {
      e.preventDefault();
      control("home.setup_close");
      closeModal();
    }
  });

  /* Website search */
  const cardByEl = new Map();
  const liveByTool = new Map();
  const liveEls = [];
  const cardItems = all("[data-tool-card]").map(el => {
    const item = {
      el,
      hay: el.getAttribute("data-search") || "",
      tool: el.getAttribute("data-tool") || "",
      mark: 0,
    };
    cardByEl.set(el, item);
    liveEls.push(el);
    liveByTool.set(item.tool, item);
    return item;
  });
  let liveOrder = cardItems.slice();
  const showFlags = new Uint8Array(cardItems.length);
  const intentCache = new Map();
  const search = byId("toolSearch");
  const clear = byId("clearSearch");
  const liveGroup = byId("liveGroup");
  const stopPreview = initPreviews(liveGroup, stopDemo, toast);
  const hint = byId("suggestionLabel");
  const emptyEl = byId("drawerEmpty");
  const emptyQ = byId("emptyQuery");
  const statusEl = byId("drawerStatus");
  tag(clear, "home.search_clear");
  tag(byId("resetSearch"), "home.search_reset");
  for (const link of all("[data-web-drawer]")) tag(link, "home.setup_web_drawer");
  let pickRank = false, orderStamp = 0, lastOrderKey = "";
  let lastEmptyQ = emptyQ?.textContent, lastStatus = statusEl?.textContent;
  function resolveIntent(q) {
    if (!q) return null;
    if (intentCache.has(q)) return intentCache.get(q);
    const hit = workflowIntent(q) || intentFor(q) || null;
    if (intentCache.size < 64) intentCache.set(q, hit);
    return hit;
  }
  function apply() {
    stopPreview();
    pickRank = true;
    const raw = search.value;
    hide(clear, !raw);
    const query = raw.trim();
    liveGroup.toggleAttribute("data-searching", !!query);
    const q = query.toLowerCase();
    const tokens = q ? q.split(/\s+/) : null;
    const tLen = tokens ? tokens.length : 0;
    const exact = q && exactApp(q);
    const intent = exact || resolveIntent(q);
    let live = 0;
    for (let i = 0; i < cardItems.length; i++) {
      const item = cardItems[i];
      let show = !exact || exact === item.tool;
      if (show && tLen && item.tool !== intent) {
        const hay = item.hay;
        if (tLen === 1) show = hay.indexOf(tokens[0]) !== -1;
        else {
          for (let k = 0; k < tLen; k++) {
            if (hay.indexOf(tokens[k]) === -1) { show = false; break; }
          }
        }
      }
      showFlags[i] = show ? 1 : 0;
      if (show) live++;
    }
    // Only suggest tools when there are no literal matches.
    const guesses = live || tLen < 2 ? null : fallbackTools(q, websiteApps);
    const gLen = guesses ? guesses.length : 0;
    hide(hint, !gLen);
    // Put the matching task first (e.g. Cutout before Clean Audio for
    // “remove background”). Keep other literal matches and the original tab order on reset.
    const priority = gLen ? guesses : intent && live > 1 ? [intent] : null;
    const pLen = priority ? priority.length : 0;
    if (gLen) {
      for (let g = 0; g < cardItems.length; g++) {
        showFlags[g] = guesses.indexOf(cardItems[g].tool) !== -1 ? 1 : 0;
      }
      live = gLen;
    }
    for (let m = 0; m < cardItems.length; m++) {
      const link = cardItems[m].el;
      hide(link, !showFlags[m]);
      hide(link.parentElement, !showFlags[m]);
    }
    const orderKey = pLen === 0 ? "" : pLen === 1 ? priority[0] : priority.join("\0");
    if (orderKey !== lastOrderKey) {
      lastOrderKey = orderKey;
      let orderedEls;
      if (pLen) {
        const stamp = ++orderStamp;
        liveOrder = [];
        orderedEls = [];
        for (let p = 0; p < pLen; p++) {
          const hit = liveByTool.get(priority[p]);
          if (hit && hit.mark !== stamp) { hit.mark = stamp; liveOrder.push(hit); orderedEls.push(hit.el); }
        }
        for (let j = 0; j < cardItems.length; j++) {
          if (cardItems[j].mark !== stamp) { liveOrder.push(cardItems[j]); orderedEls.push(cardItems[j].el); }
        }
      } else {
        liveOrder = cardItems.slice();
        orderedEls = liveEls;
      }
      liveGroup.append(...orderedEls.map(link => link.parentElement));
      liveGroup.dataset.ranked = pLen ? "1" : "";
    }
    hide(liveGroup, live === 0);
    hide(emptyEl, live > 0);
    if (emptyQ) {
      const nextEmptyQ = query ? "\u201c" + query + "\u201d" : "that";
      if (nextEmptyQ !== lastEmptyQ) emptyQ.textContent = lastEmptyQ = nextEmptyQ;
    }
    if (statusEl) {
      const nextStatus = gLen ? live + " suggested tools" : q ? live + " available now" : "";
      if (nextStatus !== lastStatus) statusEl.textContent = lastStatus = nextStatus;
    }
  }
  if (search) {
    const clearQuery = () => {
      search.value = "";
      apply();
      search.focus();
    };
    clear.addEventListener("click", clearQuery);
    // An early tap during the long scroll from Tools can leave results below the screen.
    search.addEventListener("focus", () => {
      const top = search.getBoundingClientRect().top;
      if (top < 80 || top > innerHeight * .45) search.scrollIntoView({ behavior: "instant" });
    });
    search.addEventListener("input", apply);
    search.addEventListener("change", () => {
      if (!search.value.trim()) return;
      let matches = 0;
      for (let i = 0; i < liveOrder.length; i++) if (!liveOrder[i].el.hidden) matches++;
      metric("action_taken", matches ? "search_hit" : "search_empty", { matches, intent: classifyIntent(search.value) });
    });
    addEventListener("pageshow", () => { if (search.value || !clear.hidden) apply(); }, { passive: true });
    search.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) {
        const term = search.value.trim().toLowerCase();
        let exact = null, firstHit = null, hitCount = 0;
        for (let i = 0; i < liveOrder.length; i++) {
          const entry = liveOrder[i];
          if (entry.el.hidden) continue;
          if (!firstHit) firstHit = entry.el;
          hitCount++;
          if (!exact && entry.tool === term) exact = entry.el;
        }
        if (exact) exact.click();
        else if (hitCount === 1) firstHit.click();
        else { search.blur(); search.scrollIntoView(); }
      }
      if (e.key === "Escape" && search.value) {
        e.preventDefault();
        control("home.search_clear");
        clearQuery();
      }
    });
  }
  if (!/Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || "")) {
    for (const el of all("[data-kbd]")) el.textContent = "Ctrl K";
  }
  const isTyping = el => !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
  function focusSearch() {
    // Leaving the tour loads the compact homepage, which focuses its own search.
    if (root.dataset.arrival && finishTour(true, "find")) return;
    search.focus();
    search.select();
  }
  byId("resetSearch").addEventListener("click", () => {
    search.value = "";
    apply();
    focusSearch();
  });

  doc.addEventListener("keydown", e => {
    const k = e.key, modalOpen = modal?.classList.contains("is-open");
    if (modalOpen) {
      if (k !== "Escape" && k !== "Tab" || help.open || doc.querySelector("dialog[open]")) return;
      if (k === "Escape") { e.preventDefault(); control("home.setup_close"); closeModal(); return; }
      const f = focusables();
      if (!f.length) return;
      // Some browsers skip links and buttons in their default Tab order.
      // Keep every visible setup action reachable inside the open sheet.
      e.preventDefault();
      const current = f.indexOf(doc.activeElement);
      f[current === -1 ? 0 : (current + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      return;
    }
    if (((e.metaKey || e.ctrlKey) && !e.altKey && (k === "k" || k === "K") ||
        k === "/" && !e.metaKey && !e.ctrlKey && !isTyping(e.target)) &&
        !help.open && !doc.querySelector("dialog[open]")) {
      e.preventDefault();
      control("home.search_shortcut");
      focusSearch();
    }
  });

  /* Drop an audio file anywhere to jump into Transcribe.
     The file is parked in this browser (IndexedDB "tooldrawer-handoff", store "files", key "audio")
     and a matching one-time token lets Transcribe pick it up. Nothing is uploaded. */
  const AUDIO_EXT = /\.(mp3|m4a|wav|ogg|oga|opus|webm|mp4|aac|flac|mov|caf|aiff?)$/i;
  const hasFiles = e => !!e.dataTransfer?.types && Array.prototype.includes.call(e.dataTransfer.types, "Files");
  const isAudio = f => /^(audio|video)\//.test(f.type || "") || AUDIO_EXT.test(f.name || "");
  function stash(file) {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("no idb")); return; }
      const token = crypto.randomUUID();
      let expired = false, tx;
      const timer = setTimeout(() => {
        expired = true;
        try { tx?.abort(); } catch {}
        reject(new Error("Storage timed out"));
      }, 30000);
      const req = indexedDB.open("tooldrawer-handoff", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onerror = () => { clearTimeout(timer); reject(req.error); };
      req.onsuccess = () => {
        const db = req.result;
        try {
          if (expired) { db.close(); return; }
          tx = db.transaction("files", "readwrite");
          tx.objectStore("files").put({ token, file, name: file.name, type: file.type, savedAt: Date.now() }, "audio");
          tx.oncomplete = () => { clearTimeout(timer); db.close(); resolve(token); };
          tx.onabort = () => { clearTimeout(timer); db.close(); reject(tx.error); };
        } catch (err) { clearTimeout(timer); db.close(); reject(err); }
      };
    });
  }
  let dragDepth = 0;
  function endDrag() {
    if (!dragDepth) return;
    dragDepth = 0;
    root.classList.remove("is-dragging");
  }
  addEventListener("dragenter", e => {
    if (!hasFiles(e) || (modal && !modal.hidden)) return;
    if (!dragDepth++) root.classList.add("is-dragging");
  }, { passive: true });
  addEventListener("dragleave", e => {
    if (!hasFiles(e)) return;
    if (dragDepth && !--dragDepth) root.classList.remove("is-dragging");
  }, { passive: true });
  addEventListener("dragover", e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  addEventListener("drop", e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    endDrag();
    if (modal && !modal.hidden) return;
    const file = [...(e.dataTransfer?.files || [])].find(isAudio);
    if (!file) {
      control("home.drop_not_audio");
      toast("That one is not audio. Try an MP3, M4A, WAV, or a video clip.");
      return;
    }
    control("home.drop_audio");
    toast("Opening Speech to Text with " + file.name);
    stash(file).then(
      token => { location.href = "/transcribe#handoff=" + token; },
      err => {
        reportError("storage", err, { err_site: "file_handoff" });
        toast("Could not open that file here. Open Speech to Text and choose the file directly.");
      },
    );
  });
  addEventListener("blur", endDrag, { passive: true });

  addEventListener("hashchange", syncAddHash, { passive: true });
  syncAddHash();
})();
