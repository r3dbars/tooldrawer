// The video library names its private fields _likeThis, and a minifier keeps the names of
// fields. Give each one a short name, the same in every file of the library, so the tool
// files that carry it are smaller. No public name starts with an underscore.
import fs from "node:fs";
import path from "node:path";

const PRIVATE = /(?<![\w$])_[a-z]\w*/g;
// A field reached through text would miss its new name.
const AS_TEXT = /["'`]_[a-z]\w*["'`]/;

export function shorten(sources) {
  const uses = new Map(), taken = new Set();
  for (const [file, code] of Object.entries(sources)) {
    if (AS_TEXT.test(code)) throw Error(`${file} reaches a private field by its text. Leave its names alone.`);
    for (const [name] of code.matchAll(PRIVATE)) uses.set(name, (uses.get(name) ?? 0) + 1);
    for (const [name] of code.matchAll(/(?<![\w$])_\w*/g)) taken.add(name);
  }
  const short = new Map();
  let next = 0;
  for (const name of [...uses.keys()].sort((a, b) => uses.get(b) - uses.get(a) || (a < b ? -1 : 1))) {
    let to;
    do to = "_" + (next++).toString(36); while (taken.has(to));
    short.set(name, to);
  }
  return Object.fromEntries(Object.entries(sources).map(([file, code]) => [file, code.replace(PRIVATE, name => short.get(name))]));
}

export function shortNames() {
  let folder, files;
  return {
    name: "short-names",
    setup(build) {
      build.onLoad({ filter: /[\\/]mediabunny[\\/]dist[\\/]modules[\\/].*\.js$/ }, ({ path: file }) => {
        folder ??= file.match(/^.*?[\\/]mediabunny[\\/]dist[\\/]modules(?=[\\/])/)[0];
        files ??= shorten(Object.fromEntries(fs.readdirSync(folder, { recursive: true })
          .filter(name => name.endsWith(".js"))
          .map(name => [path.join(folder, name), fs.readFileSync(path.join(folder, name), "utf8")])));
        if (!files[file]) throw Error(`${file} is outside ${folder}.`);
        return { contents: files[file], loader: "js" };
      });
    },
  };
}
