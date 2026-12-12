export function initShowcase() {
  const film = document.querySelector("#film");
  const video = film.querySelector("video");
  const audio = document.querySelectorAll(".sample audio");
  const error = document.querySelector("#playbackError");

  function pauseSamples() {
    for (const clip of audio) clip.pause();
  }

  for (const clip of audio) {
    const button = clip.previousElementSibling;
    const name = button.querySelector(".track").textContent.trim();
    function sync() {
      button.classList.toggle("playing", !clip.paused);
      button.setAttribute("aria-label", (clip.paused ? "Play " : "Pause ") + name);
      button.style.setProperty("--progress", (clip.currentTime / clip.duration || 0) * 100 + "%");
    }
    for (const event of ["playing", "timeupdate", "pause"]) clip.addEventListener(event, sync);
    button.addEventListener("click", () => {
      error.textContent = "";
      const start = clip.paused;
      pauseSamples();
      if (start) clip.play().catch(e => {
        if (e.name === "AbortError") return;
        error.classList.remove("sr");
        error.textContent = "Couldn’t play this sample. Try again or open the tool below it.";
      });
    });
  }

  const slider = document.querySelector(".wipe input");
  slider.addEventListener("input", () => {
    slider.parentElement.style.setProperty("--split", slider.value + "%");
    slider.setAttribute("aria-valuetext", slider.value + "% original");
  });
  document.querySelector("#watch").addEventListener("click", () => {
    pauseSamples();
    film.showModal();
    video.play().catch(() => {}); // Native controls remain available.
  });
  film.addEventListener("close", () => {
    video.pause();
    video.currentTime = 0;
  });
  film.addEventListener("click", event => {
    if (event.target === film) film.close();
  });

  return function stopDemo() {
    pauseSamples();
    if (film.open) film.close();
  };
}
