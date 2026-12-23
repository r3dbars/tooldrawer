// Drawers that open when you press their front. The markup comes from slot() in bits.mjs.
// Inside an element with data-slots only one drawer is open at a time.
export default ({ sound, goTo }) => {
  const set = (slot, open, loud = true) => {
    if (slot.classList.contains('open') === open) return;
    slot.classList.toggle('open', open); slot.querySelector(':scope > .front').setAttribute('aria-expanded', open);
    if (loud) sound.ui(open ? 'open' : 'shut', { v: .5 });
    slot.dispatchEvent(new CustomEvent('slot', { bubbles: true, detail: { open } })); // for chapters that want to react
  };
  const open = (slot, loud) => { slot.closest('[data-slots]')?.querySelectorAll('.slot.open').forEach(o => o !== slot && set(o, false, false)); set(slot, true, loud); };
  document.addEventListener('click', e => { const slot = e.target.closest('.slot > .front')?.parentElement; if (slot) slot.classList.contains('open') ? set(slot, false) : open(slot); });
  // A link or an address like #add-claude opens that drawer and goes there. Old bookmarks use these too.
  const byName = (id, go) => { const slot = id ? document.getElementById(id) : null; if (!slot?.classList.contains('slot')) return; open(slot, false); if (go) goTo(slot); };
  document.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (a) byName(a.getAttribute('href').slice(1)); }); // main.js does the going
  addEventListener('hashchange', () => byName(location.hash.slice(1), true)); byName(location.hash.slice(1), true);
};
