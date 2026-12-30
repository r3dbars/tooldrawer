// What a person sees after device-check.js has looked at their device, before
// anything downloads. docs/device-check-spec.md explains the three outcomes.
import { button, el, line } from "../../tools/controls.js";
import { checkDevice, rememberTry, size } from "../../tools/device-check.js";
import { MODEL_NEEDS } from "../../tools/model-needs.js";
import { savedCache } from "../offline.js";

// Nothing is built: no accounts, payments or servers. The key only says so and links to
// this page. docs/new-tool-playbook.md has the rules for changing that.
const PRO = "/pro";

/** The message and its keys. `on` holds try, smaller(needs) and again. */
export function deviceOffer(needs, result, on = {}, saved = false) {
  const box = el("div", "device-offer"), text = el("div", "note");
  // Styled here so that pages which never show it don't carry it.
  Object.assign(box.style, { display: "grid", gap: "12px" });
  text.setAttribute("role", "status");
  box.append(text);
  const say = (...parts) => { text.textContent = parts.filter(Boolean).join(" "); };
  if (result.verdict === "pass") {
    say(result.reason, saved ? "The model is already here." : `The first time, it downloads ${size(needs.downloadMB)}.`, result.note);
    return box;
  }
  say(result.reason, result.note);
  const keys = [];
  // A free way to do the job always comes before the paid one.
  if (result.smaller && on.smaller) keys.push(button(`Use ${result.smaller.needs.name} (${size(result.smaller.needs.downloadMB)})`, () => on.smaller(result.smaller.needs), true));
  if (result.fix === "again") keys.push(button("Check again", () => { on.control?.("studio.retry"); on.again?.(); }));
  if (result.verdict === "borderline") keys.push(button("Try anyway", () => on.try?.(), !keys.length));
  else {
    const about = el("div", "note", "Pro would run it on ToolDrawer's server. It isn't open.");
    keys.push(button("Use Pro in the cloud", () => {
      about.textContent = "Pro isn't open. Nothing was sent and there's nothing to pay. ";
      const more = el("a", "", "What Pro would be");
      more.href = PRO;
      about.append(more);
    }));
    about.setAttribute("role", "status");
    box.append(line(...keys), about);
    return box;
  }
  box.append(line(...keys));
  return box;
}

/**
 * Checks the device for one tool and shows the outcome at the top of its first screen.
 * `key` is its entry in model-needs.js. Without one there is nothing to check. A tool
 * with an entry of its own passes `needs`.
 * `hold` lists the nodes that start a download. They step aside until the person
 * chooses. A panel that also works without the model holds none, and asks `holds`
 * before it downloads. The message goes before `at`, and `next` gets the focus after a
 * choice. `smaller(needs)` switches to the smaller model. Without it, none is offered.
 * Resolves when the check is done, to { holds, focus(), close() }.
 */
export async function deviceGate({ key, needs = MODEL_NEEDS[key], hold = [], at = hold[0], next = hold[0], control, smaller }) {
  if (!needs) return {};
  let box, holds = false;
  const wait = on => {
    holds = on;
    for (const node of hold) node.hidden = on;
  };
  const look = async again => {
    const saved = !!needs.bucket && await savedCache(needs.bucket).then(cache => cache?.keys()).then(keys => keys?.some(k => k.url.includes(needs.repo ?? ""))).catch(() => false);
    const result = await checkDevice(needs, { saved, again });
    const settled = result.verdict === "pass" || result.verdict === "borderline" && result.tried;
    box?.remove();
    box = undefined;
    wait(!settled);
    // Someone who already chose to go ahead gets the tool as it always was.
    if (result.verdict === "pass" ? result.why === "unchecked" : settled) return;
    box = deviceOffer(needs, result, {
      control,
      smaller: smaller && (other => { smaller(other); next.focus(); }),
      try() {
        rememberTry(needs.key);
        close();
        next.focus();
      },
      again: () => look(true).then(() => holds ? focus() : next.focus()),
    }, saved);
    // The keys and text get their look from the file tools' shell. Bring it where there is none.
    if (!at.closest(".studio")) box.classList.add("studio");
    at.before(box);
  };
  const close = () => { box?.remove(); wait(false); };
  const focus = () => box?.querySelector("button")?.focus();
  await look(false);
  return { get holds() { return holds; }, focus, close };
}
