import { mountHistory } from "./history.mjs";

const preview = document.querySelector("#preview");
const save = document.querySelector("#save");
const make = document.querySelector("#make");
let url, index = 0;

function display(png) {
  const previous = url;
  url = URL.createObjectURL(png);
  preview.src = save.href = url;
  preview.hidden = save.hidden = false;
  if (previous) URL.revokeObjectURL(previous);
}

const history = mountHistory(document.querySelector("#history"), display);
make.onclick = () => {
  make.disabled = true;
  const remember = history.beginImage();
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 240;
  const brush = canvas.getContext("2d");
  brush.fillStyle = ["#203456", "#783851", "#21595d"][index % 3];
  brush.fillRect(0, 0, 480, 240);
  brush.fillStyle = "#ffd082";
  brush.beginPath();
  brush.arc(72 + (index++ % 7) * 56, 105, 50, 0, Math.PI * 2);
  brush.fill();
  brush.fillStyle = "#15263a";
  for (let x = 0; x < 480; x += 8) brush.fillRect(x, 166 + 18 * Math.cos(x / 48), 8, 100);
  canvas.toBlob(png => {
    make.disabled = false;
    if (!png) return;
    display(png);
    void remember(png);
  }, "image/png");
};

addEventListener("pagehide", event => {
  if (event.persisted) return;
  history.dispose();
  if (url) URL.revokeObjectURL(url);
});
