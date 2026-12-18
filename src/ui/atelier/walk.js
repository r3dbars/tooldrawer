import { copySetupText } from "../setup-copy.js";
import { control, reportError } from "../metrics.js";

const outcomes = {
  voice: ["Text to Speech", "Use your text"],
  transcribe: ["Speech to Text", "Use your audio"],
  cutout: ["Remove background", "Use your photo"],
  "clean-audio": ["Reduce background noise", "Use your audio"],
  upscale: ["Enhance image", "Use your image"],
};

// Show both ends of the comparison once. Leave the slider alone as soon as
// someone touches it, focuses it or scrolls past the example.
function introduceComparison(box) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  if (box.hidden || motion.matches) return;
  const range = box.querySelector("input");
  let frame, start;
  const set = (n) => {
    range.value = n;
    range.oninput();
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    box.removeEventListener("pointerdown", stop, true);
    box.removeEventListener("focusin", stop);
    range.removeEventListener("input", stop);
  };
  function sweep(now) {
    start ??= now;
    const t = Math.min(1, (now - start) / 2000);
    if (motion.matches || t === 1) {
      set(50);
      stop();
      return;
    }
    set(Math.round(50 + 43 * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t) ** .5));
    frame = requestAnimationFrame(sweep);
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= .7 && !frame) frame = requestAnimationFrame(sweep);
    else if (frame && !entry.isIntersecting) {
      set(50);
      stop();
    }
  }, { threshold: [0, .7] });
  box.addEventListener("pointerdown", stop, true);
  box.addEventListener("focusin", stop);
  range.addEventListener("input", stop);
  observer.observe(box);
}

// Give the listener the sample they just heard. These are the demo recordings,
// separate from the WAVs generated in the tools.
function sampleResult(article, d) {
  const result = document.createElement("div");
  result.className = "sample-result";
  result.hidden = true;
  if (d.id === "transcribe") {
    const quote = document.createElement("q");
    quote.textContent = d.text.join(" ");
    const copy = document.createElement("button");
    copy.textContent = "Copy quote";
    copy.setAttribute("aria-live", "polite");
    let timer;
    copy.onclick = async () => {
      clearTimeout(timer);
      control("atelier.sample_copy_quote", { tool: d.id });
      try {
        await copySetupText(quote.textContent, result);
        copy.textContent = "Copied";
      } catch (err) {
        reportError("output", err, { tool: d.id });
        const range = document.createRange();
        range.selectNodeContents(quote);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        copy.textContent = "Copy the selected text";
      }
      timer = setTimeout(() => (copy.textContent = "Copy quote"), 2000);
    };
    result.append(quote, copy);
  } else {
    const save = document.createElement("a");
    save.href = "/examples/" + (d.id === "voice" ? d.clip : "clean") + ".mp3";
    save.download = d.id === "voice" ? "tiny-radio.mp3" : "cleaned-sample.mp3";
    save.dataset.tdControl = "atelier.sample_save";
    save.textContent = d.id === "voice" ? "Save voiceover ↓" : "Save clean audio ↓";
    result.append(save);
  }
  article.append(result);
}

// Default homepage. The compact chooser remains available with ?walk=0.
export function mountWalk(demo, demos, makeDemo, bindDemo) {
  document.body.classList.add("walk");
  const intro = document.querySelector(".intro");
  const nav = document.querySelector("header nav");
  const search = intro.querySelector("[data-search]");
  search.classList.remove("td-ask");
  search.replaceChildren(search.querySelector("svg"));
  search.dataset.tip = "Search tools";
  const tour = nav.querySelector('a[href="/?tour=1"]');
  tour.textContent = "Tour";
  tour.removeAttribute("data-tip");
  document.querySelector("footer div").prepend(tour);
  nav.replaceChildren(search, nav.querySelector("#sound"));

  const actions = intro.querySelector(".actions");
  const topActions = actions.cloneNode(false);
  topActions.append(actions.querySelector('a[href="#add"]').cloneNode(true));
  actions.replaceWith(topActions);
  const stage = document.getElementById("stage");
  const samples = stage.querySelector("#samples");
  samples.textContent = "What you can do";
  stage.replaceChildren(samples, demo);

  for (const d of demos) {
    const article = makeDemo(d);
    article.id = "show-" + d.id;
    const heading = article.querySelector("h3");
    heading.removeAttribute("aria-live");
    heading.id = "title-" + d.id;
    const [title, action] = outcomes[d.id];
    heading.textContent = title;
    article.prepend(heading);
    article.setAttribute("aria-labelledby", heading.id);
    // One link below the illustration opens this exact example in the tool.
    const link = article.querySelector(".try-example");
    link.replaceChildren(action + " ", link.querySelector("span"));
    link.setAttribute("aria-label", action + " in " + d.name);
    const description = article.querySelector(".description");
    if (d.labels) {
      description.querySelector("p").className = "walk-instruction";
      description.querySelector(".zoom").classList.remove("secondary");
    } else {
      // Show the script before Play so visitors can follow the words they hear.
      if (d.id === "voice") heading.after(description.querySelector(".lines"));
      sampleResult(article, d);
    }
    demo.append(article);
    bindDemo(d, article);
    if (d.labels) introduceComparison(article.querySelector(".compare"));
  }

  const drawer = document.getElementById("drawer");
  drawer.setAttribute("aria-label", "More tools");
  drawer.replaceChildren(actions);
  const chat = actions.querySelector(".in-chat");
  const setup = document.querySelector("#faq details:last-child");
  setup.querySelector("summary").textContent = "Can I use these tools in Claude or ChatGPT?";
  setup.querySelector("p").innerHTML =
    'Yes. If you’re writing in <a href="#add-claude">Claude</a> or <a href="#add-chatgpt">ChatGPT</a>, connect ToolDrawer and ask “Use ToolDrawer to read this draft aloud.” Your chat app may require a paid plan. The MCP app also works in <a href="#add-code">coding tools like Cursor</a>. ';
  setup.querySelector("p").append(chat);
  drawer.insertAdjacentHTML(
    "afterend",
    `<section id="why" aria-labelledby="why-title">
      <h2 id="why-title">Why I’m building ToolDrawer</h2>
      <p>When I picture what ToolDrawer could become, I think of Wikipedia. Anyone can use it for free, and anyone can help make it better.</p>
      <p>I love the idea that the phone you already own could do more a year from now than it does today. That’s why I’m betting on small, open-weight models.</p>
      <p>I’ll know I’m getting it right when I hear someone tell a friend, “I went from a draft in ChatGPT to a voiceover I actually used.”</p>
      <p class="signoff">Justin</p>
    </section>`,
  );
}
