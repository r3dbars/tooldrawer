import { assetBase, examples } from "./examples.js";
import { editSample, sampleRate } from "./edit-sample.js";
import { encodeWav } from "./encode-wav.js";
import { scanFiles } from "./local-vision.js";
import { textWorkflow, feedback } from "./workflow-text.js";
import { contacts, receipts } from "./workflow-tables.js";
import { audioWorkflow, subtitlesWorkflow } from "./workflow-audio.js";
import { images, forms, formSample, searchable } from "./workflow-images.js";

async function samples(ctx) {
  const text = (s, name = "Example.txt") => new File([s], name, { type: "text/plain" });
  switch (ctx.tool.id) {
    case "edit-audio": {
      const response = await fetch(assetBase + "/examples/heart.mp3", { signal: ctx.signal });
      if (!response.ok) throw Error("Sample unavailable. Choose a recording instead.");
      const [take] = await editSample(await response.arrayBuffer());
      return [new File([encodeWav([take], sampleRate)], "Lemons.wav", { type: "audio/wav" })];
    }
    case "find-source":
    case "compare-estimates":
      return [
        text("Installation included $250\nDelivery $40\nCleanup excluded", "North.txt"),
        text("Delivery included\nInstallation $300", "South.txt"),
      ];
    case "private-copy":
      return [
        text("Please contact Jordan at hello@example.com."),
        text("Follow up with hello@example.com on Friday.", "Reply.txt"),
      ];
    case "support-ticket":
      return [text("Open the account for test@example.com."), text("Error 409. Could not save.", "Save.txt")];
    case "listening-queue":
      return [text("A red kite flew over the harbor."), text("The sun was setting.", "Evening.txt")];
    case "missing-receipts":
      return [
        text("Date,Merchant,Amount\n12/11/2026,River Market,32.95\n12/12/2026,South Books,14.00", "Statement.csv"),
        text("River Market\n12/11/2026\nTotal $32.95"),
      ];
    case "clean-contacts":
      return [
        text(
          "Name,Email,City\nAlex Kim,alex@example.com,\nAlex K,alex@example.com,Dover\nRowan Hill,rowan@example.org,York",
          "Contacts.csv",
        ),
      ];
    case "feedback":
      return [
        text(
          "My order arrived late.\nThe new price is too high.\nDelivery took a week.\nPlease reduce the subscription price.",
        ),
      ];
    case "translate-subtitles":
      return [
        text(
          "1\n00:00:00,000 --> 00:00:02,500\nHola, buenos días.\n\n2\n00:00:03,000 --> 00:00:05,000\nGracias por venir.",
          "Hola.srt",
        ),
      ];
    case "fill-forms":
      return [await formSample()];
    case "searchable-pdf":
    case "find-screenshot":
      return examples("extract", ctx);
    case "blur-faces": {
      const c = document.createElement("canvas");
      c.width = c.height = 400;
      const g = c.getContext("2d");
      function oval(x, y, w, h, color) {
        g.fillStyle = color;
        g.beginPath();
        g.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = "#a7bdc8";

      g.fillRect(0, 0, 400, 400);
      oval(200, 173, 123, 149, "#482919");
      oval(200, 202, 108, 136, "#efc5a3");
      for (const x of [153, 247]) {
        oval(x, 157, 32, 7, "#62351b");
        oval(x, 181, 23, 10, "#ffffff");
        oval(x, 181, 10, 10, "#352618");
        oval(x, 181, 6, 6, "#151213");
        oval(x - 4, 178, 3, 3, "#ffffff");
      }
      oval(200, 222, 12, 17, "#dca683");
      oval(200, 235, 20, 7, "#c28e71");
      oval(200, 237, 10, 4, "#de9f7f");
      oval(200, 274, 38, 12, "#b65b49");
      oval(200, 268, 35, 6, "#fff9ee");
      return [new File([await new Promise((r) => c.toBlob(r))], "Portrait.png", { type: "image/png" })];
    }
    case "product-photos":
      return examples("cutout", ctx);
    case "handwriting": {
      const c = document.createElement("canvas");
      c.width = 880;
      c.height = 130;
      const g = c.getContext("2d");
      g.fillStyle = "white";
      g.fillRect(0, 0, 880, 130);
      g.fillStyle = "#242933";
      g.font = "italic 66px cursive";
      g.fillText("Bread and butter", 40, 90);
      return [new File([await new Promise((r) => c.toBlob(r))], "Practice.png", { type: "image/png" })];
    }
    default:
      return examples("clip", ctx);
  }
}
export async function runWorkflow(ctx, files, sample) {
  if (sample) files = await samples(ctx);
  ctx.signal.throwIfAborted();
  const id = ctx.tool.id;
  if (files.length > 12) throw Error("Choose up to 12 files per batch.");
  if (id === "compare-estimates" && (files.length < 2 || files.length > 4))
    throw Error("Choose two to four estimates together.");
  if (files.some((f) => /\.(txt|md|csv|srt|vtt)$/i.test(f.name) && f.size > 3000000))
    throw Error("Keep text and CSV files below 3 MB each.");
  switch (id) {
    case "speaker-turns":
    case "bleep":
    case "clip-proof":
    case "edit-audio":
    case "find-sound":
      return audioWorkflow(ctx, files[0]);
    case "translate-subtitles":
      return subtitlesWorkflow(ctx, files[0]);
    case "clean-contacts":
      return contacts(ctx, files[0]);
    case "missing-receipts":
      return receipts(ctx, files);
    case "feedback":
      return feedback(ctx, files[0]);
    case "fill-forms":
      return forms(ctx, files);
    case "searchable-pdf":
      return searchable(ctx, files);
    case "handwriting":
    case "blur-faces":
    case "product-photos":
      return images(ctx, files);
    default: {
      const pages = [];
      for (const file of files) {
        const preview = file.type.startsWith("image/") ? ctx.url(file) : null;
        const pageFile = /\.pdf$/i.test(file.name) || file.type === "application/pdf" ? file : null;
        let pageIndex = 0;
        await scanFiles(ctx, [file], ({ name, text }) =>
          pages.push({ name, text, preview, pageFile, pageIndex: ++pageIndex }),
        );
      }
      return textWorkflow(ctx, pages);
    }
  }
}
