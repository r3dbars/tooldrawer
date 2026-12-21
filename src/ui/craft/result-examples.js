// Fixed results can be inspected before downloading a model. The actual
// “Try a sample” action still runs the tool and produces a file to keep.
const photo = (file, label, alt) =>
  `<figure><div><img src="/examples/${file}.webp" loading="lazy" alt="${alt}"></div><figcaption>${label}</figcaption></figure>`;
const clip = (file, label) =>
  `<figure><figcaption>${label}</figcaption><audio aria-label="${label}" controls preload="metadata" src="/examples/${file}.mp3"></audio></figure>`;

const results = {
  cutout: photo("studio", "Original", "Headphones in a recording studio") +
    photo("studio-cutout", "Background removed", "The same headphones on a transparent background"),
  upscale: photo("dial", "Original", "Close-up of a low-resolution dial") +
    photo("dial-3x", "3× larger", "The same dial after upscaling"),
  transcribe: clip("podcast", "Sample recording") +
    "<p>“We started this podcast in a closet. Now we have a studio.”</p>",
  "clean-audio": clip("original", "Original") + clip("clean", "Noise reduced"),
};

let example;
export function showResultExample(id) {
  if (!example && !Object.hasOwn(results, id)) return;
  if (!example) {
    example = document.createElement("section");
    example.className = "result-example";
    example.setAttribute("aria-label", "Example result");
    document.getElementById("saveNotice").after(example);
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
  example.dataset.example = id;
  example.innerHTML = example.hidden ? "" : results[id];
}
