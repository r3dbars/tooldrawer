import { searchCatalog } from "../worker/catalog.js";

export function intentFor(query) {
  const q = String(query).toLowerCase().replace(/[\W_]+/g, " ").trim();
  const has = s => new RegExp("\\b(" + s + ")\\b").test(q);
  const page = has("pdf|scan(ned)?|screenshot|image|photo|picture|printed|document|jpe?g|png");
  const audio = has("audio|speech|video|recording|meeting|interview|voice|voicemail|podcast|mp[34]|m4a|wav|webm|mov");
  const book = has("pdf|(e|text)?book|article|markdown|chapters?");
  const clean = has("silence removal|denoise|noise|noisy|hiss|hum|buzz|chatter|static|clean (up )?(audio|.*recording)|(trim|cut|shorten|remove|reduce|tighten).*?(pauses?|silence|gaps?|dead air)");
  const read = has("aloud|out loud|listen to(?! .*(recording|meeting|memo|audio|video|article .*pasted))|narrate|narrators?|read .*to me|(in)?to speech");
  const text = has("spoken words|(in)?to (plain )?te?xt|write down|type out|transcribe|(check|verify|confirm).*quotes?");
  // A request to listen to a draft differs from turning speech into a draft.
  if ((audio && has("word for word|verbatim")) || has("dictate|talk to type") || (has("mic|speak") && has("notes?|typing|words appear"))) return "transcribe";
  if (has("hear|listen|play") && has("reply|answer|draft|email|typos?|what you (just )?wrote") && !audio && !book) return "voice";
  if (has("scribble over|paint over|cover|hide|mask|black out") && has("names?|personal|signatures?|numbers?|address")) return "redact";
  if ((has("receipts?|invoices?") && has("spent|totals?|purchases?")) || (has("table|ocr") && has("cells|rows|columns"))) return "spreadsheet";
  if (audio && !clean && has("intro|outro|seconds? of|just the audio|only the audio|drop the first|cut the last")) return "clip";
  if (has("heat ?map|attention|saliency|catch(?:es)? (?:the|my) eye|gaze|look first")) return "attention";
  if (!has("screenshots?") && has("charts?|figures?|graphs?|plots?|illustrations?|tables? as images")) return "charts";
  if (has("grab (?:an? |one |that |the )?(?:item|object|anything)|magic touch|(?:tap|select|pick|lift|isolate).*?(?:object|item|subject|one thing)|tap to cut")) return "grab";
  if (has("white ?board|straighten|perspective|deskew|board photo|board picture")) return "whiteboard";
  if (!has("false starts?") && has("thumbs? up|good takes?|video takes?|gesture|take markers?|best takes?|marked takes?")) return "takes";
  if (has("dumpling|animated sticker|reaction gif|selfie.*gif")) return "dumpling";
  if (has("colou?ring|stencil|tracing|line art")) return "trace";
  if (has("retouch|inpaint|eraser|leash|(remove|erase).*?(distraction|object)")) return "erase";
  if (has("compare.*(versions|revisions|estimates|drafts)|what changed")) return "compare";
  if (has("wrong client|client names?|recipient|proposal")) return "client-check";
  if (has("thread|chat history|conversation handoff|relevant messages")) return "fit-thread";
  if (has("upscale|super resolution") || page && has("enlarge|sharpen|bigger|higher resolution|3x")) return "upscale";
  if (has("cluster|by topic|themes") || has("notes|ideas|feedback") && has("group|sort|organi[sz]e")) return "cluster";
  if (has("youtube") && has("captions?|subtitles?|transcri\\w*")) return "transcribe";
  const hits = {
    voice: !has("voicemail") && (has("tts|voice ?over|speak") || read && !book),
    audiobook: has("audio ?book") || book && read,
    transcribe: has("dictation|stt|transcription|transcribe|read .*voicemail|(a|written) transcript") && !page || audio && text,
    extract: has("ocr") || page && (text || has("(copy|get|read|extract|grab).*?(words|text)|editable text")),
    spreadsheet: has("csv|excel|spreadsheet|google sheets|into a sheet|extract .*tables?|receipts?.*totals?"),
    caption: has("captions?|subtitles?|srt|(web)?vtt"),
    redact: has("redact|black out|(remove|hide|blur|mask|cover).*(email|phone|address|name|contact|personal|sensitive|number)"),
    "clean-audio": clean,
    cutout: has("transparent|stickers?|cutout|cut out .*photo") || !clean && has("(erase|remove) (the )?background(?! music)"),
    clip: has("sound ?bite|snippet|(make|save|cut) .*clip|^clip the") || !page && has("(find|save|cut).*(quote|moment|part)") || !clean && audio && has("trim"),
  };
  const ids = Object.keys(hits).filter(id => hits[id]);
  return ids.length === 1 ? ids[0] : null;
}

// Reuse the agent catalog entirely on-device. Never treat filler words
// (which return the whole catalog) as recommendations.
export function fallbackTools(query, scope) {
  const q = query.trim();
  if (!/\S\s+\S/.test(q) || q.length > 512) return [];
  const { liveMatches, totalLive } = searchCatalog(q, scope);
  return liveMatches.length === totalLive ? [] : liveMatches.slice(0, 3).map(t => t.id);
}
