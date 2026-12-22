// Fixed results can be inspected before downloading a model. The actual
// “Try a sample” action still runs the tool and produces a file to keep.
// The second photo waits for layout, so the pair does not delay the first paint.
const photo = (file, label, alt, attrs = "") =>
  `<figure><div><img src="/examples/${file}.webp" alt="${alt}"${attrs}></div><figcaption>${label}</figcaption></figure>`;
// The player cannot show a length before it has the file, so the caption does.
const clip = (file, label, length) =>
  `<figure><figcaption>${label} · ${length}</figcaption><audio aria-label="${label}" controls preload="none" src="/examples/${file}.mp3"></audio></figure>`;

const results = {
  cutout: photo("studio", "Original", "Headphones in a recording studio") +
    photo("studio-cutout", "Background removed", "The same headphones on a transparent background", ' loading="lazy"'),
  upscale: photo("dial", "Original", "Close-up of a low-resolution dial") +
    photo("dial-3x", "3× larger", "The same dial after upscaling", ' loading="lazy"'),
  transcribe: clip("podcast", "Sample recording", "0:04") +
    "<p>“We started this podcast in a closet. Now we have a studio.”</p>",
  "clean-audio": clip("original", "Original", "0:04") + clip("clean", "Noise reduced", "0:04"),
};

// The server sends the first tool's example with the page (src/worker/pages.js),
// so its photos start loading before any script runs.
export const resultExample = (id) => Object.hasOwn(results, id)
  ? `<section class="result-example" aria-label="Example result" data-example="${id}">${results[id]}</section>`
  : "";

let example;
export function showResultExample(id) {
  if (!example) {
    // Adopt the server's example even when a link opens another tool, so it is swapped out.
    example = document.querySelector(".result-example");
    if (!example) {
      if (!Object.hasOwn(results, id)) return;
      document.getElementById("saveNotice").insertAdjacentHTML("afterend", resultExample(id));
      example = document.querySelector(".result-example");
    }
    // Recordings download when someone reaches for them, not with the page.
    const fetchClip = ({ target }) => { if (target.preload === "none") target.preload = "auto"; };
    example.addEventListener("pointerover", fetchClip);
    example.addEventListener("focusin", fetchClip);
    // A clip that failed to download goes back to its first state, so Play can try again.
    example.addEventListener("error", ({ target }) => {
      if (target.localName !== "audio") return;
      target.preload = "none";
      target.load();
    }, true);
    // Don't play over a recording or another clip.
    const pause = event => {
      for (const audio of example.querySelectorAll("audio")) {
        if (audio !== event.target && !audio.paused) audio.pause();
      }
    };
    document.addEventListener("play", pause, true);
    document.addEventListener("click", e => { if (!example.contains(e.target)) pause(e); }, true);
    document.addEventListener("change", pause, true);
    document.addEventListener("visibilitychange", e => { if (document.hidden) pause(e); });
    window.addEventListener("pagehide", pause);
  }
  example.querySelectorAll("audio").forEach(audio => audio.pause());
  example.hidden = !Object.hasOwn(results, id);
  if (example.dataset.example === id) return;
  example.dataset.example = id;
  example.innerHTML = results[id] ?? "";
}
