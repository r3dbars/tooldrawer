// Fixed samples only. The bars are normalized levels from the corresponding clips.
const radio = "0007946acd9a878511bb7a8bb834430000000002d7cfedca31a9655000b27ca82aa96625743000000";
const street = "44544edcfe768cb544afd58c84765a975644555454444444444ed6c95aecc9bc96776644455454444";
const cleaned = "003ffc5c71ebb863b64100000009db7cdbd664200000";

function recording(file, label, levels, caption) {
  const bars = Array.from(levels, (level, i) => {
    const h = parseInt(level, 16);
    return `M${i * 5 + 2} ${17 - h}v${h * 2 + 1}`;
  }).join("");
  return `<button type="button" data-clip="/examples/${file}.mp3" aria-label="Play ${label}">
    <svg class="clip-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4L21 12 7 20Z"/><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>
    <svg class="clip-wave" viewBox="0 0 ${levels.length * 5} 35" preserveAspectRatio="none" aria-hidden="true">
      <path d="${bars}" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
    </svg>
    <span>${caption}</span>
  </button>`;
}

function comparison(left, right, before, after, label) {
  return `<div class="comparison">
    <img loading="lazy" src="${right}" alt="">
    <img loading="lazy" src="${left}" alt="">
    <span>${before}</span><span>${after}</span>
    <div class="split"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 8-4 4 4 4m6-8 4 4-4 4"/></svg></div>
    <input type="range" min="0" max="100" value="50" aria-label="${label}" aria-valuetext="50% original">
  </div>`;
}

export const cardPreviews = {
  voice: `<div class="clip-panel">
    <p>“A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.”</p>
    ${recording("speech/v1/af_heart-radio", "voiceover sample", radio, "0:06")}
  </div>`,
  youtube: `<div class="clip-panel">
    <p>Search the transcript or jump to a moment in the video.</p>
    <p class="clip-transcript"><span>00:12</span>Start with a sheet of paper.<span>00:16</span>Fold it in half.</p>
  </div>`,
  transcribe: `<div class="clip-panel">
    ${recording("original", "transcript recording", street, "0:05")}
    <p class="clip-transcript"><span>00:00</span>A red kite flew across the sky.<span>00:03</span>I could hear the ocean.</p>
  </div>`,
  cutout: comparison("/examples/headphones.webp", "/examples/headphones-cutout.webp",
    "Original", "Cutout", "Compare headphones with and without the background"),
  "clean-audio": `<div class="clip-panel cleanup">
    ${recording("original", "original noisy audio", street, "Original")}
    ${recording("clean", "enhanced audio", cleaned, "Cleaned")}
  </div>`,
  upscale: comparison("/art/grid/drawer-1x.webp", "/art/grid/drawer-3x.webp",
    "256 px", "768 px", "Compare the original drawer with the 3× enlargement"),
};
