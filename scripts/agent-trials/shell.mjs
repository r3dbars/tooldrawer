// Finds the ToolDrawer commands a shell line really runs. Words inside a quoted string, a comment,
// a heredoc or the arguments of another program (echo, grep, man) are text, not a run.
// Reads structure only: it never runs anything, and it cannot tell which side of && or || was reached.

const SHELLS = /^(?:ba|z|da|k)?sh$/;
const RESERVED = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}"]);
const GLOBAL_FLAGS = new Set(["--json", "-q", "--quiet", "--full", "--offline"]);
// Programs that run the command after them, with their options that take a value.
const WRAPPERS = {
  time: ["-f", "-o"], parallel: ["-j", "--jobs"], env: ["-u", "-C", "--unset", "--chdir"], command: [], exec: ["-a"], nohup: [], builtin: [], sudo: ["-u", "-g"], caffeinate: ["-t", "-w"],
  nice: ["-n"], stdbuf: ["-i", "-o", "-e"], timeout: ["-s", "-k", "--signal", "--kill-after"], gtimeout: ["-s", "-k", "--signal", "--kill-after"],
  xargs: ["-n", "-P", "-I", "-L", "-d", "-s", "-E", "-a"],
};
const RUNNERS = { npx: [], bunx: [], pnpx: [], npm: ["exec", "x"], pnpm: ["dlx", "exec"], yarn: ["dlx", "exec"], bun: ["x"] };
const PRODUCT = /^tooldrawer(?:@[\w.^~-]+)?(?:\.mjs)?$/;
const base = word => word.split("/").at(-1);
const isProduct = word => PRODUCT.test(word.startsWith("tooldrawer@") ? word : base(word));

// Index just past the ")" that closes a substitution whose body starts at i.
function closing(src, i) {
  for (let depth = 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (c === "'") { const end = src.indexOf("'", i + 1); if (end < 0) return src.length; i = end; }
    else if (c === '"') { for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === "\\") i++; }
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return src.length;
}

// Every simple command in the text as { words, heredoc, target }, including those inside $(…) and
// backticks. target is the file its output goes to.
function simpleCommands(text, depth = 0) {
  if (depth > 20) return [];
  const src = String(text), out = [];
  let words = [], word = null, skip = false, target = null, heredoc = null, pending = [], i = 0;
  const endWord = () => { if (word !== null) { if (skip) { if (skip === "out") target = word; skip = false; } else words.push(word); word = null; } };
  const endCommand = () => {
    endWord(); skip = false;
    if (words.length) { const command = { words, heredoc: "", target }; out.push(command); if (heredoc) heredoc.command = command; }
    words = []; target = null; heredoc = null;
  };
  // Substitutions run wherever they sit, except in single quotes.
  const substitution = () => {
    if (src[i] === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== "`") end += src[end] === "\\" ? 2 : 1;
      out.push(...simpleCommands(src.slice(i + 1, end), depth + 1));
      i = end + 1;
    } else {
      const end = closing(src, i + 2);
      out.push(...simpleCommands(src.slice(i + 2, end - 1), depth + 1));
      i = end;
    }
    word = (word ?? "") + "$()";
  };
  while (i < src.length) {
    const c = src[i], next = src[i + 1];
    if (c === "\\") { if (next !== "\n") word = (word ?? "") + (next ?? ""); i += 2; }
    else if (c === "'") { const end = src.indexOf("'", i + 1); word = (word ?? "") + src.slice(i + 1, end < 0 ? undefined : end); i = end < 0 ? src.length : end + 1; }
    else if (c === '"') {
      word ??= "";
      for (i++; i < src.length && src[i] !== '"';) {
        if (src[i] === "\\") { word += /["\\$`]/.test(src[i + 1]) ? src[i + 1] : src[i + 1] === "\n" ? "" : src.slice(i, i + 2); i += 2; }
        else if (src[i] === "`" || (src[i] === "$" && src[i + 1] === "(")) substitution();
        else word += src[i++];
      }
      i++;
    }
    else if (c === "`" || ((c === "$" || c === "<" || c === ">") && next === "(")) substitution();
    else if (c === "#" && word === null) { while (i < src.length && src[i] !== "\n") i++; }
    else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      if (/^\d+$/.test(word ?? "")) word = null;
      endWord();
      const here = /^<<-?(?!<)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(src.slice(i, i + 200));
      if (here) { heredoc = { end: here[1] ?? here[2] ?? here[3], command: null }; pending.push(heredoc); i += here[0].length; }
      else { const op = /^(?:<<<|&>>|&>|>>|>\||>&|<&|<>|<<|<|>)/.exec(src.slice(i, i + 3))[0]; i += op.length; skip = /^>[>|]?$/.test(op) ? "out" : "other"; }
    }
    else if (c === "\n") {
      endCommand(); i++;
      for (const doc of pending) {
        const lines = src.slice(i).split("\n"), at = lines.findIndex(line => line.trim() === doc.end);
        const body = lines.slice(0, at < 0 ? undefined : at).join("\n");
        if (doc.command) doc.command.heredoc = body;
        i = at < 0 ? src.length : Math.min(src.length, i + body.length + (at ? 1 : 0) + lines[at].length);
      }
      pending = [];
    }
    else if (";&|()".includes(c)) { endCommand(); i++; }
    else if (/\s/.test(c)) { endWord(); i++; }
    else { word = (word ?? "") + c; i++; }
  }
  endCommand();
  return out;
}

const afterOptions = (words, valued) => {
  let i = 0;
  while (i < words.length && words[i].startsWith("-") && words[i] !== "--") i += valued.includes(words[i]) ? 2 : 1;
  return words.slice(words[i] === "--" ? i + 1 : i);
};

function product(args) {
  // Global options work before the command too: tooldrawer --json speak "Hi".
  const first = args.find(a => !GLOBAL_FLAGS.has(a));
  if (!first) return [];
  const end = args.indexOf("--"), flags = end < 0 ? args : args.slice(0, end);
  return [flags.includes("--help") || flags.includes("-h") ? "help" : first];
}

// memory holds what earlier commands set up: plain variables, and scripts written with a heredoc.
function resolveCommand({ words, heredoc = "", target }, depth, memory) {
  const set = [];
  while (words.length && (RESERVED.has(words[0]) || /^\w+\+?=/.test(words[0]))) { set.push(words[0]); words = words.slice(1); }
  if (!words.length) for (const word of set) { const m = /^(\w+)=(.*)$/s.exec(word); if (m) memory.set("$" + m[1], m[2]); }
  if (!words.length || depth > 6) return [];
  const variable = memory.get(words[0].replace(/^\$\{(\w+)\}$/, "$$$1"));
  if (words[0].startsWith("$") && variable) words = [...variable.split(/\s+/), ...words.slice(1)];
  const [head, ...args] = words, name = base(head);
  const nested = text => readCommands(text, depth + 1, memory);
  const inner = words => resolveCommand({ words, heredoc }, depth + 1, memory);
  if (["cat", "tee"].includes(name) && heredoc) { memory.set(base(target ?? args.at(-1) ?? ""), heredoc); return []; }
  if (isProduct(head)) return product(args);
  if (SHELLS.test(name)) {
    const flag = args.findIndex(a => /^-\w*c$/.test(a));
    if (flag >= 0) return nested(args[flag + 1] ?? "");
    const script = args.find(a => !a.startsWith("-"));
    return nested((script ? memory.get(base(script)) : heredoc) ?? "");
  }
  if (head.includes("/") && memory.has(name)) return nested(memory.get(name));
  if (name === "eval") return nested(args.join(" "));
  if (name === "find") {
    const at = args.findIndex(a => /^-(?:exec|ok)(?:dir)?$/.test(a));
    return at < 0 ? [] : inner(args.slice(at + 1));
  }
  if (Object.hasOwn(WRAPPERS, name)) {
    if (name === "command" && /^-[vV]/.test(args[0] ?? "")) return [];
    const rest = afterOptions(args, WRAPPERS[name]);
    return inner(name.endsWith("timeout") ? rest.slice(1) : rest);
  }
  const verb = Object.hasOwn(RUNNERS, name) && RUNNERS[name].length ? afterOptions(args, []) : null;
  if (Object.hasOwn(RUNNERS, name) && (!verb || RUNNERS[name].includes(verb[0]))) {
    const own = verb ? verb.slice(1) : args;
    const call = own.findIndex(a => a === "-c" || a === "--call"), rest = afterOptions(own, ["-p", "--package"]);
    if (rest.length && isProduct(rest[0])) return product(rest.slice(1).filter((a, i) => i || a !== "--"));
    return call >= 0 ? nested(own[call + 1] ?? "") : [];
  }
  if (name === "node" || name === "bun") {
    const rest = afterOptions(args, ["-r", "--require", "--import"]);
    return rest.length && isProduct(rest[0]) ? product(rest.slice(1)) : [];
  }
  return [];
}

// The subcommand of each ToolDrawer run in a shell command, by npx, a global bin or the checkout
// script. A run with --help or -h only reads help, so it is "help".
function readCommands(text, depth, memory) {
  return simpleCommands(text).flatMap(command => resolveCommand(command, depth, memory));
}
export const cliCommands = shell => readCommands(shell, 0, new Map());

// The same for a session's commands in order: a script written in one can run in a later one.
export function sessionCommands(shells) {
  const memory = new Map();
  return shells.map(shell => readCommands(shell, 0, memory));
}
