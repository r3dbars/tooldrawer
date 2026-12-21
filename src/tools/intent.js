import { searchCatalog } from "../worker/catalog.js";

export function intentFor(query) {
  const q = String(query).toLowerCase().replace(/[\W_]+/g, " ").trim();
  const has = s => new RegExp("\\b(" + s + ")\\b").test(q);
  const page = has("pdf|scan(ned)?|screenshot|image|photo|picture|printed|document|jpe?g|png");
  const audio = has("audio|speech|video|recording|meeting|interview|voice|voicemail|podcast|mp[34]|m4a|wav|webm|mov");
  const clean = has("silence removal|denoise|noise|noisy|hiss|hum|buzz|chatter|static|clean (up )?(audio|.*recording|.*voice (memo|note)|.*memo)|(trim|cut|shorten|remove|reduce|tighten).*?(pauses?|silence|gaps?|dead air)");
  const read = has("aloud|out loud|listen to(?! .*(recording|meeting|memo|audio|video))|narrate|narrators?|read .*to me|(in)?to speech");
  const text = has("spoken words|(in)?to (plain )?te?xt|write down|type out|transcribe");
  // A request to listen to a draft differs from turning speech into a draft.
  if ((audio && has("word for word|verbatim")) || has("dictate|talk to type") || (has("mic|speak") && has("notes?|typing|words appear"))) return "transcribe";
  if (has("hear|listen|play") && has("reply|answer|draft|email|typos?|what you (just )?wrote") && !audio) return "voice";
  if (has("upscale|super resolution") || page && has("enlarge|sharpen|bigger|higher resolution|3x")) return "upscale";
  const hits = {
    voice: !has("voicemail") && (has("tts|voice ?over|speak") || read),
    transcribe: has("dictation|stt|transcription|transcribe|read .*voicemail|(a|written) transcript") && !page || audio && text,
    "clean-audio": clean,
    cutout: has("transparent|stickers?|cutout|cut out .*photo") || !clean && has("(erase|remove) (the )?background(?! music)"),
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
