// The transcript as a page of text you can select and delete, but not type in.
// It is a real editable region, so the caret, Shift with the arrow keys, double
// click and a phone's selection handles all work the way they do elsewhere.
const PARAGRAPH = 1.2, LONG = 90;
const seconds = piece => (piece.end - piece.start).toFixed(1);

// Lists of piece numbers. A new paragraph starts at a sentence end that is
// followed by a long gap, or once the paragraph has run on.
export function paragraphs(pieces) {
  const out = [];
  let words = 0;
  pieces.forEach((piece, i) => {
    const before = pieces[i - 1], spoken = before?.pause ? pieces[i - 2] : before;
    const gap = !before ? 0 : before.pause ? before.end - before.start : piece.start - before.end;
    const stop = /[.?!…]["”’)]*$/.test(spoken?.text ?? "");
    if (!out.length || stop && !piece.pause && (gap > PARAGRAPH || words > LONG)) {
      out.push([]);
      words = 0;
    }
    out.at(-1).push(i);
    if (!piece.pause) words++;
  });
  return out;
}

// The piece being heard at `time`, or -1 before the first word is spoken.
export function pieceAt(pieces, time) {
  let low = 0, high = pieces.length;
  while (low < high) {
    const middle = low + high >> 1;
    if (pieces[middle].end > time) high = middle;
    else low = middle + 1;
  }
  return !pieces[low] || time < (pieces[low].spokenAt ?? 0) ? -1 : low;
}

export function createTranscript(node, pieces, { onCut, onRestore, onSeek, onPlay, onUndo, onRedo, onSelect }) {
  const life = new AbortController(), { signal } = life;
  let spans = [], current = null, touch = false, press = null, held = null;
  node.contentEditable = "true";
  node.spellcheck = false;
  // No on-screen keyboard. There is nothing to type.
  node.setAttribute("inputmode", "none");
  node.setAttribute("role", "textbox");
  node.setAttribute("aria-multiline", "true");
  for (const name of ["autocorrect", "autocapitalize"]) node.setAttribute(name, "off");

  const textOf = i => spans[i].firstChild;
  const idOf = target => {
    const span = target?.nodeType === 1 ? target.closest("[data-i]") : target?.parentElement?.closest("[data-i]");
    return span && node.contains(span) ? Number(span.dataset.i) : -1;
  };

  function render() {
    current = null;
    spans = [];
    node.replaceChildren(...paragraphs(pieces).map(list => {
      const paragraph = document.createElement("p");
      for (const i of list) {
        const piece = pieces[i], span = spans[i] = document.createElement("span");
        span.dataset.i = i;
        span.textContent = piece.pause ? seconds(piece) + "s" + (piece.manual ? " · review" : "") : piece.text;
        span.className = piece.pause ? "pause" : piece.filler ? "filler" : "";
        paragraph.append(span, " ");
      }
      return paragraph;
    }));
    paint(true);
  }
  function paint(all) {
    spans.forEach((span, i) => {
      const piece = pieces[i], cut = !!piece.cut;
      if (!all && span.classList.contains("cut") === cut) return;
      span.classList.toggle("cut", cut);
      if (cut) span.setAttribute("role", "deletion");
      else span.removeAttribute("role");
      if (cut) span.title = "Cut. Click to put it back.";
      else if (piece.pause) span.title = "Pause of " + seconds(piece) + " seconds";
      else span.removeAttribute("title");
    });
  }

  // Pieces the selection touches, as [first, last]. A half-selected word counts.
  function selected() {
    const selection = getSelection();
    if (!spans.length || !selection.rangeCount || !node.contains(selection.anchorNode) || !node.contains(selection.focusNode)) return null;
    const range = selection.getRangeAt(0), edge = range.cloneRange();
    const search = test => {
      let low = 0, high = spans.length;
      while (low < high) {
        const middle = low + high >> 1;
        if (test(middle)) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    edge.collapse(true);
    const first = search(i => edge.comparePoint(textOf(i), textOf(i).length) > 0);
    edge.setStart(range.endContainer, range.endOffset);
    edge.collapse(true);
    const last = search(i => edge.comparePoint(textOf(i), 0) >= 0) - 1;
    return { first, last, empty: selection.isCollapsed };
  }
  function caret(i, end = false) {
    if (spans[i]) getSelection().collapse(textOf(i), end ? textOf(i).length : 0);
  }
  function choose(first, last) {
    getSelection().setBaseAndExtent(textOf(first), 0, textOf(last), textOf(last).length);
  }
  function range() {
    const at = selected();
    return at && !at.empty && at.last >= at.first ? [at.first, at.last] : null;
  }
  // Each repeat of a held key widens the cut that key is making, so a phrase goes
  // without flashes between words. Undo steps back one word at a time. A new press, a moved caret or a
  // word put back meanwhile starts a new cut.
  function remove(back, repeat = false) {
    const selection = getSelection(), picked = range(), at = selected();
    const run = repeat && held?.node === selection.anchorNode && held.offset === selection.anchorOffset ? held : null;
    held = null;
    if (!at) return;
    let [first, last] = picked ?? [];
    if (!picked) {
      // With only a caret, take the nearest word still in the video.
      let i = back ? at.last : at.first;
      while (pieces[i]?.cut) i += back ? -1 : 1;
      if (!pieces[i]) return;
      first = last = i;
      if (run) {
        const from = Math.min(i, run.first), to = Math.max(i, run.last);
        if (pieces.slice(from, to + 1).every((piece, n) => piece.cut || from + n === i)) [first, last] = [from, to];
      }
    }
    onCut(first, last);
    caret(back ? first : last, !back);
    held = { first, last, node: selection.anchorNode, offset: selection.anchorOffset };
  }
  const open = i => pieces[i].cut ? onRestore(i) : onSeek(i);

  const on = (target, type, fn) => target.addEventListener(type, fn, { signal });
  on(node, "beforeinput", event => {
    event.preventDefault();
    if (event.inputType.startsWith("delete")) remove(!/Forward/.test(event.inputType));
    if (event.inputType === "historyUndo") onUndo();
    if (event.inputType === "historyRedo") onRedo();
  });
  // Accents and other composed input cannot be refused, so undo what it did.
  on(node, "input", render);
  on(node, "compositionend", render);
  on(node, "keydown", event => {
    if (event.isComposing) return;
    const act = {
      Backspace: () => remove(true, event.repeat),
      Delete: () => remove(false, event.repeat),
      " ": onPlay,
      Escape: () => getSelection().collapseToStart(),
      Enter() {
        const at = selected();
        if (at) open(Math.min(at.first, spans.length - 1));
      },
    }[event.key];
    if (!act || event.key === "Escape" && !range() || event.key === " " && (event.metaKey || event.ctrlKey || event.altKey)) return;
    event.preventDefault();
    event.stopPropagation();
    // Holding Delete keeps cutting. Holding Space or Enter must not flicker.
    if (!event.repeat || event.key === "Backspace" || event.key === "Delete") act();
  });
  for (const type of ["dragstart", "drop", "paste"]) on(node, type, event => event.preventDefault());
  on(node, "cut", event => {
    event.preventDefault();
    event.clipboardData?.setData("text/plain", getSelection().toString());
    remove(true);
  });
  on(node, "pointerdown", event => {
    touch = event.pointerType === "touch";
    press = event.button || event.shiftKey ? null : { x: event.clientX, y: event.clientY, at: performance.now() };
  });
  on(node, "click", event => {
    const start = press, i = idOf(event.target);
    press = null;
    if (!start || i < 0 || event.detail > 1 || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    if (!getSelection().isCollapsed && !(touch && range()) || performance.now() - start.at > 500) return;
    const cut = pieces[i].cut;
    open(i);
    // A finger has no Delete key, so pick the word up for the Delete button.
    if (touch && !cut) choose(i, i);
  });
  // Snap to whole words after the browser finishes selecting. A new drag
  // must keep its own anchor even if the previous release was delayed.
  let snap;
  const cancelSnap = () => clearTimeout(snap);
  on(document, "pointerdown", cancelSnap);
  signal.addEventListener("abort", cancelSnap, { once: true });
  on(document, "pointerup", () => {
    cancelSnap();
    if (touch || !node.contains(document.activeElement)) return;
    snap = setTimeout(() => {
      if (!node.contains(document.activeElement)) return;
      const picked = range();
      if (picked) choose(...picked);
    });
  });
  on(document, "selectionchange", () => onSelect(range()));
  render();

  return {
    range, caret, paint: () => paint(false),
    // Marks the word being spoken and returns it, for followWords.
    mark(time) {
      const span = spans[pieceAt(pieces, time)] ?? null;
      if (span !== current) {
        current?.classList.remove("now");
        span?.classList.add("now");
        current = span;
      }
      return span;
    },
    destroy: () => life.abort(),
  };
}
