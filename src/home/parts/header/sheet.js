// How the pictures of the tools are kept. A sheet has a row per tool, and each row is a strip: how that tool rocks in its slot, how it is
// picked up, the job it does, and last the outline it leaves when it is out. pictures/make.mjs makes them, tools.js and card.js play them.
export const ROCK = 7, LIFT = 6, JOB = 20; // how many pictures each part of the strip has
export const LYING = (ROCK - 1) / 2; // rocking goes from one side to the other, and in the middle it lies still
export const OUTLINE = ROCK + LIFT + JOB;

// The two sheets for the tray, the finer one first. `wide` and `high` are one picture, `up` is how far it begins above its slot, and `size` is one
// unit of the 3D tool. All in cells of the pattern.
export const SHEETS = [
  { name: 'tools', pictures: OUTLINE + 1, wide: 48, high: 56, up: 1, size: 48 },
  { name: 'tools-small', pictures: OUTLINE + 1, wide: 38, high: 44, up: 0, size: 37.5 }, // for phones and narrow windows
];
// The one for the card is twice as fine, so that a tool twice as big still has dots as small as those of the page.
// It has only the job, and before it the tool as it is held.
export const BIG = { name: 'tools-big', pictures: JOB + 1, wide: 96, high: 112, size: 96 };

// Tells style.css which one the tools in `el` are on.
export const use = (el, { name, pictures, wide, high }) => {
  el.dataset.sheet = name;
  for (const [key, value] of Object.entries({ strip: pictures, sw: wide, sh: high })) el.style.setProperty('--' + key, value);
};
