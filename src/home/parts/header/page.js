// How the header suits the page it stands on.

// Calls back when something that matches comes into view, and when the last of it is gone.
const watch = (selector, change, rootMargin = '0px') => {
  const seen = new Set();
  const eye = new IntersectionObserver(list => {
    for (const e of list) if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target);
    change(seen.size > 0);
  }, { rootMargin });
  document.querySelectorAll(selector).forEach(el => eye.observe(el));
};

// Something in the bar that comes and goes in dots. It can turn round on its way.
const inDots = (el, dissolve, still, ms = 260) => {
  let k = 0, to = 0, last = 0;
  const step = now => {
    const by = (now - last) / ms;
    last = now;
    k = to ? Math.min(1, k + by) : Math.max(0, k - by);
    dissolve(el, k);
    if (k !== to) requestAnimationFrame(step);
  };
  dissolve(el, 0);
  return on => {
    if (on === (to === 1)) return;
    const resting = k === to;
    to = on ? 1 : 0;
    if (still) { dissolve(el, k = to); return; }
    if (resting) { last = performance.now(); requestAnimationFrame(step); }
  };
};

// What the page itself shows in big letters, the header doesn't say as well. Call what this returns when the drawer opens or shuts:
// `open`, and whether the tray is `deep`, with more than one row.
export const suitPage = (hd, dissolve, still) => {
  const NAME = '.name', OFFER = '#open .btn[href="#ask"]', there = selector => document.querySelector(selector) !== null;
  const logo = inDots(hd.querySelector('.mark'), dissolve, still), link = inDots(hd.querySelector('.wide'), dissolve, still);
  const now = { named: there(NAME), offered: there(OFFER), open: false, deep: false }; // in view, until the browser has looked
  const update = news => {
    Object.assign(now, news);
    logo(!now.named || now.open && now.deep); // a deep tray covers the big name
    link(!now.offered || now.open);
  };
  watch(NAME, on => update({ named: on }), '-60px 0px 0px');
  watch(OFFER, on => update({ offered: on }));
  watch('#open .hi,#end .hi,#lost .hi', on => hd.classList.toggle('calm', on));
  update();
  return update;
};

// On a phone and on a tablet the edge of the open drawer would cut some words of the first screen in half. They step aside until it is shut.
export const makeRoom = dissolve => {
  const words = [...document.querySelectorAll('#open .name,#open h1,#open .more p')];
  let cut = [];
  const show = k => { for (const el of cut) dissolve(el, 1 - 1.4 * k); };
  return {
    show,
    // edge: how far down the window the open drawer reaches.
    find(edge) {
      show(0);
      cut = words.filter(el => { const box = el.getBoundingClientRect(); return box.top < edge + 10 && box.bottom > edge; });
    },
  };
};

// On a page that is not the long one, such as the one for a wrong address: what it doesn't have is on the home page, the logo goes there too,
// and there is no opening to play again.
export const leadHome = (hd, home) => {
  if (!document.getElementById('open')) {
    const mark = hd.querySelector('.mark');
    mark.href = home;
    mark.setAttribute('aria-label', 'ToolDrawer, to the home page');
    document.getElementById('again')?.remove();
  }
  for (const a of hd.querySelectorAll('.in a[href^="#"]')) if (!document.querySelector(a.hash)) a.href = home + a.hash;
};
