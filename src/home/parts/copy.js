// Any button with data-copy="some text" copies that text and says so for a moment.
const put = async text => {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // Older browsers, and pages opened from a file.
  const t = Object.assign(document.createElement('textarea'), { value: text }); t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { t.remove(); }
};
export default ({ sound, tell }) => document.addEventListener('click', async e => {
  const b = e.target.closest('[data-copy]'); if (!b || b.__busy) return;
  const label = b.querySelector('.label') ?? b, was = label.textContent, ok = await put(b.dataset.copy);
  b.__busy = true; label.textContent = ok ? 'Copied' : 'Select it by hand'; tell(label.textContent); if (ok) sound.ui('note', { n: 9, v: .08 });
  setTimeout(() => { label.textContent = was; b.__busy = false; }, 1600);
});
