// Fixed samples only. The bars are normalized levels from the corresponding clips.
const radio = "0007946acd9a878511bb7a8bb834430000000002d7cfedca31a9655000b27ca82aa96625743000000";
const podcast = "000007fc8cdcd8c8359944998669c858bbb776231000000000001bdcdd9a8b7998c89865511000000";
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

function comparison(left, right, before, after, label, zoom = false) {
  return `<div class="comparison">
    <img loading="lazy" decoding="async" src="${right}" alt="${label}">
    <div class="original"><img loading="lazy" decoding="async" src="${left}" alt=""></div>
    <span>${before}</span><span>${after}</span>
    <div class="split"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 8-4 4 4 4m6-8 4 4-4 4"/></svg></div>
    <input type="range" min="0" max="100" value="50" aria-label="${label}" aria-valuetext="50% original">
    ${zoom ? `<button class="zoom" type="button">
      <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2.5" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M6 10h8"/><path d="M10 6v8"/></svg>
      <b>Close-up</b></button>` : ""}
  </div>`;
}

function scene(photo, alt, player) {
  return `<img class="scene" src="/examples/${photo}.webp" width="1100" height="1100" alt="${alt}" loading="lazy" decoding="async">${player}`;
}

function samples(studio) {
  const illustration = studio ? (_photo, _alt, player) => `<div class="scene" aria-hidden="true"></div>${player}` : scene;
  const headphones = studio ? "studio" : "headphones";
  const detail = studio ? "dial" : "macaw";
  return {
    voice: illustration("radio", "A cat rests against an orange radio on a windowsill overlooking the sea", `<div class="clip-panel">
      <p class="script-line"><span>A tiny radio sat on the windowsill.</span><span>Every morning at seven, it played the sound of the sea.</span></p>
      ${recording("speech/v1/af_heart-radio", "voiceover sample", radio, "0:06")}
    </div>`),
    transcribe: illustration("podcast", "A podcast guest in purple headphones speaking into an orange microphone", `<div class="clip-panel">
      ${recording("podcast", "transcript recording", podcast, "0:05")}
      <p class="clip-transcript"><span><time>00:00</time>We started this podcast in a closet.</span><span><time>00:03</time>Now we have a studio.</span></p>
    </div>`),
    cutout: comparison(`/examples/${headphones}.webp`, `/examples/${headphones}-cutout.webp`,
      "Original", "Cutout", "Compare headphones with and without the background"),
    "clean-audio": illustration("cassette", "Purple cassette recorder with orange keys", `<div class="clip-panel cleanup">
      ${recording("original", "original noisy audio", street, "Original")}
      ${recording("clean", "enhanced audio", cleaned, "Cleaned")}
    </div>`),
    upscale: comparison(`/examples/${detail}.webp`, `/examples/${detail}-3x.webp`,
      "Original · 224 px", "3× · 672 px", `Compare the original ${detail} with the 3× enlargement`, true),
  };
}

export const cardPreviews = samples(false);
export const studioPreviews = samples(true);
