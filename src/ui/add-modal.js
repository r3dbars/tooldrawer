// The connection dialog belongs to the website. Chat hosts are already connected.
import markup from "./add-modal.html" with { type: "text" };
import { control, reportError } from "./metrics.js";
import { closest } from "./closest.js";
import { sheetOpened } from "./sheet-back.js";
import { HOSTED_MCP_URL, SETUP, AGENT_COMMANDS, FILE_PRIVACY, PRIVACY_TIP, firstRun, selectForCopy } from "../connectors.js";

const MCP_NAME = "tooldrawer";
function moveThumb(seg, noAnim = false, thumbEl) {
  if (!seg) return;
  const active = seg.querySelector('[aria-selected="true"],[aria-checked="true"]');
  const thumb = thumbEl || seg.querySelector(".thumb");
  if (!active || !thumb) return;
  // Batch layout reads before style writes to avoid a forced reflow.
  const w = active.offsetWidth;
  if (!w) return;
  const left = active.offsetLeft;
  if (noAnim) thumb.style.transition = "none";
  thumb.style.width = w + "px";
  thumb.style.transform = `translateX(${left - 2}px)`;
  if (noAnim) {
    void thumb.offsetWidth;
    thumb.style.transition = "";
  }
}

export function createAddDialog({ state, copyText, escapeHtml, canWriteUrl, closeDrawer, toolById, tick }) {
  document.body.insertAdjacentHTML("beforeend", markup);
  let modalHost = "claude";
  let lastFocus;
  let sheetClosed;
  const modalEl = document.getElementById("addModal");
  const mcpUrlText = document.getElementById("mcpUrlText");
  const hostSeg = document.getElementById("hostSeg");
  const hostPanel = document.getElementById("hostPanel");
  const cliList = document.getElementById("cliList");
  const hostBtns = [...hostSeg.querySelectorAll("button[data-host]")];
  const hostThumb = hostSeg.querySelector(".thumb");
  const mcpCopyBtn = modalEl.querySelector("[data-copy='mcp']");
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let staticRendered = false;
  let lastPanelKey = "";
  let hostStatusEl = null;

  const b64json = (obj) => btoa(JSON.stringify(obj));

  const HOSTS = {
    claude: { name: "Claude", settings: SETUP.claude.href, ...SETUP.claude },
    chatgpt: { name: "ChatGPT", settings: SETUP.chatgpt.href, ...SETUP.chatgpt },
  };

  const COPY_ICON =
    '<svg class="i-idle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
    '<svg class="i-done" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 12.6l4.1 4L18.5 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function renderHostPanel() {
    const key = modalHost + "\0" + state.activeTab;
    if (key === lastPanelKey && hostStatusEl) {
      if (hostStatusEl.textContent) hostStatusEl.textContent = "";
      return;
    }
    lastPanelKey = key;
    const h = HOSTS[modalHost];
    hostPanel.setAttribute("aria-label", h.name + " setup");
    hostPanel.innerHTML = `
      <a class="hw-btn primary wide" style="margin-top:12px" href="${escapeHtml(h.settings)}" target="_blank" rel="noopener noreferrer" data-open-host data-td-control="extras.add_open_${modalHost}">${escapeHtml(h.action)}</a>
      <p class="step-tx" role="status"></p>
      <ol class="add-steps">${h.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>
      <p class="step-tx" style="margin-top:8px"><span>${escapeHtml(h.phone)}</span></p>
      <p class="step-tx add-first"><b>Then try it</b><span>${escapeHtml(firstRun(modalHost, toolById(state.activeTab), { mention: false }))}</span></p>`;
    hostStatusEl = hostPanel.querySelector('[role="status"]');
  }

  function renderModalStatic() {
    if (staticRendered) return;
    staticRendered = true;
    const url = HOSTED_MCP_URL;
    mcpUrlText.textContent = url;
    document.getElementById("connectorPrivacy").textContent = FILE_PRIVACY + " " + PRIVACY_TIP;

    document.getElementById("lnkLmstudio").href =
      `lmstudio://add_mcp?name=${MCP_NAME}&config=${encodeURIComponent(b64json({ url }))}`;

    cliList.innerHTML = AGENT_COMMANDS
      .map(
        (c) => `
        <div class="cli-row">
          <span class="cli-name">${escapeHtml(c.name)}</span>
          <div class="cli-command">
            <code tabindex="-1">${escapeHtml(c.cmd)}</code>
            <span role="status"></span>
          </div>
          <button type="button" class="act" data-copy="${escapeHtml(c.id)}" aria-label="Copy ${escapeHtml(c.name)} command">
            ${COPY_ICON}<span class="l-idle">Copy</span><span class="l-done">Copied</span>
          </button>
        </div>`
      )
      .join("");
  }

  function setHost(host) {
    if (!HOSTS[host]) return;
    modalHost = host;
    for (let i = 0; i < hostBtns.length; i++) {
      const b = hostBtns[i];
      const on = b.dataset.host === host;
      b.tabIndex = on ? 0 : -1;
      const sel = on ? "true" : "false";
      if (b.getAttribute("aria-selected") !== sel) b.setAttribute("aria-selected", sel);
    }
    moveThumb(hostSeg, false, hostThumb);
    renderHostPanel();
  }

  function flashCopied(btn) {
    tick(true);
    clearTimeout(btn._t);
    const label = btn.querySelector("[data-label]");
    if (label) {
      if (!btn._idle) btn._idle = label.textContent;
      label.textContent = "Copied";
      btn.classList.add("done");
      btn._t = setTimeout(() => {
        label.textContent = btn._idle;
        btn.classList.remove("done");
      }, 1600);
      return;
    }
    btn.classList.remove("done");
    void btn.offsetWidth;
    btn.classList.add("done");
    btn._t = setTimeout(() => btn.classList.remove("done"), 1800);
  }

  // The Copy keys change their own label; this tells a screen reader the same thing once.
  const copiedEl = document.getElementById("addCopied");
  function announceCopied(text) {
    if (!copiedEl) return;
    copiedEl.textContent = "";
    requestAnimationFrame(() => { copiedEl.textContent = text; });
  }

  function focusables() {
    return Array.from(
      modalEl.querySelectorAll('summary,a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"])')
    ).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null && (el.matches("summary") || !el.closest("details:not([open])")));
  }

  function openAddModal(host) {
    if (state.modalOpen) return;
    control("extras.add_open");
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    state.modalOpen = true;
    sheetClosed = sheetOpened(closeAddModal);
    lastFocus = document.activeElement === document.body ? document.querySelector(".topbar [data-open-add]") : document.activeElement;
    tick(true);
    renderModalStatic();
    setHost(host || modalHost);
    modalEl.hidden = false;
    document.body.classList.add("modal-open");
    requestAnimationFrame(() => {
      if (!state.modalOpen) return;
      modalEl.classList.add("open");
      moveThumb(hostSeg, true, hostThumb);
      if (modalEl.contains(document.activeElement)) return;
      mcpCopyBtn?.focus({ preventScroll: true });
    });
  }

  function closeAddModal() {
    if (!state.modalOpen) return;
    state.modalOpen = false;
    sheetClosed?.();
    clearCopyNotices();
    modalEl.classList.remove("open");
    document.body.classList.remove("modal-open");
    const done = () => {
      if (!state.modalOpen) modalEl.hidden = true;
    };
    if (reducedMotion?.matches) done();
    else setTimeout(done, 220);
    if (/^#add(?:-claude|-chatgpt)?$/.test(window.location.hash) && canWriteUrl()) {
      try {
        history.replaceState(history.state, "", window.location.pathname + window.location.search);
      } catch (err) {
        reportError("ui", err);
      }
    }
    lastFocus?.focus?.({ preventScroll: true });
  }

  function clearCopyNotices() {
    if (hostStatusEl) hostStatusEl.textContent = "";
    for (const note of cliList.querySelectorAll('[role="status"]:not(:empty)')) note.textContent = "";
  }

  // Fade a command's edge only while more of it waits there.
  function syncFades() {
    const codes = [...cliList.querySelectorAll("code")];
    const more = codes.map((el) => el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
    codes.forEach((el, i) => el.classList.toggle("more", more[i]));
  }

  function setupModal() {
    cliList.addEventListener("scroll", syncFades, { capture: true, passive: true });
    // A summary is not a button. Record the person's toggle before it changes.
    const advanced = modalEl.querySelector("details.advanced");
    advanced?.addEventListener("toggle", syncFades);
    advanced?.querySelector("summary")?.addEventListener("click", () => control("extras.add_advanced", { on: !advanced.open }));
    hostSeg.addEventListener("keydown", e => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === "Home" ? "claude" : e.key === "End" ? "chatgpt" :
        modalHost === "claude" ? "chatgpt" : "claude";
      if (next !== modalHost) control("extras.add_host_" + next);
      setHost(next);
      hostSeg.querySelector('[aria-selected="true"]').focus();
    });

    hostSeg.addEventListener("click", (e) => {
      const b = closest(e.target, "button[data-host]");
      if (!b || b.dataset.host === modalHost) return;
      if (HOSTS[b.dataset.host]) control("extras.add_host_" + b.dataset.host);
      tick(true);
      setHost(b.dataset.host);
    });

    modalEl.addEventListener("click", async (e) => {
      if (e.target === modalEl || closest(e.target, "[data-close-add]")) {
        // The close button carries its own label. A backdrop tap does not.
        if (e.target === modalEl) control("extras.add_dismiss");
        closeAddModal();
        return;
      }
      const copyBtn = closest(e.target, "[data-copy]");
      if (copyBtn) {
        const id = copyBtn.dataset.copy;
        const url = HOSTED_MCP_URL;
        const text = id === "mcp" ? url : AGENT_COMMANDS.find((c) => c.id === id)?.cmd;
        if (!text) return;
        // Slot 0 is the URL, 1 and up are the command-line rows in order.
        const slot = { index: id === "mcp" ? 0 : 1 + AGENT_COMMANDS.findIndex((c) => c.id === id) };
        control(id === "mcp" ? "extras.add_copy_url" : "extras.add_copy_cli", slot);
        const copied = await copyText(text);
        if (!state.modalOpen) return;
        clearCopyNotices();
        syncFades();
        if (copied) {
          flashCopied(copyBtn);
          announceCopied(id === "mcp" ? "URL copied." : "Command copied.");
        } else {
          control("extras.add_copy_blocked", slot);
          const row = copyBtn.closest(".cli-row");
          const content = row ? row.querySelector("code") : mcpUrlText;
          const note = row ? row.querySelector('[role="status"]') : hostStatusEl;
          note.textContent = row ? "Copy blocked. Copy the selected command." : "Copy blocked. Copy the selected URL.";
          selectForCopy(content);
          syncFades(); // A blocked command wraps, so nothing waits past its edge.
          (row || content).scrollIntoView({ block: "center" });
        }
        return;
      }
      if (closest(e.target, ".app-key,[data-open-host]")) tick(true);
    });

    document.addEventListener(
      "keydown",
      (e) => {
        if (!state.modalOpen) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          control("extras.add_dismiss");
          closeAddModal();
          return;
        }
        if (e.key === "Tab") {
          const els = focusables();
          if (!els.length) return;
          const first = els[0];
          const last = els[els.length - 1];
          if (e.shiftKey && (document.activeElement === first || !modalEl.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !modalEl.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
          }
        }
      },
      true
    );
  }

  setupModal();
  return { open: openAddModal, close: closeAddModal, resize() { moveThumb(hostSeg, true, hostThumb); syncFades(); } };
}
