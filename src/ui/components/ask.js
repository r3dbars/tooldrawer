import { showBeside } from "./beside.js";

// A yes or no question in the app's own box. Resolves true only for the yes key.
// Escape, the first key or a tool switch (it closes .host-save) all mean no, and
// the browser puts focus back where it was.
export function ask(title, text, yes, no) {
  return new Promise(resolve => {
    const node = (tag, words) => Object.assign(document.createElement(tag), { textContent: words });
    const dialog = node("dialog", ""), heading = node("h2", title), body = node("p", text), keys = node("div", "");
    dialog.className = "host-save ask";
    heading.id = "ask-title";
    body.id = "ask-text";
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", body.id);
    const key = (words, answer) => {
      const button = node("button", words);
      button.type = "button";
      button.onclick = () => dialog.close(answer);
      return button;
    };
    keys.append(key(no, "no"), key(yes, "yes"));
    dialog.append(heading, body, keys);
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "yes");
    }, { once: true });
    document.body.append(dialog);
    showBeside(dialog);
  });
}
