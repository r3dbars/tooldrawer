// Pure artwork URL helpers kept separate from websiteApps/websiteIntros so
// initial website tool bundles never pull in the full catalog map.
export const websiteArt = (id, { lazy = true } = {}) =>
  `<img alt="" width="60" height="42"${lazy ? ' loading="lazy"' : ""} decoding="async" src="/art/tools/${id}.svg">`;

export function websiteIcon(id) {
  return `/art/tools/${id}.svg`;
}
