import { NO_TOOL, TOOLS_CATALOG, cutsVideoSpeech, searchCatalog, transcriptionFirst, wantsVerticalVideo } from "../worker/catalog.js";
import { isBareFilename } from "./search-filenames.js";
import { boxWords } from "./box-words.js";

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
  if (has("diari[sz]\\w*|who spoke when|who said what|(identify|label|separate) (the |each )?speakers?")) return "identify-speakers";
  if (has("(remove|strip|separate|get rid of) (the )?(background )?(music|soundtrack|song|score)|isolate (the )?(voice|vocals?|dialogue) from music")) return "remove-music";
  if (has("(find|search|locate) (the )?(best |top )?(moments?|scenes?|highlights?)|highlight finder|clip finder")) return "find-moments";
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

/**
 * Order `tools` for a request, likeliest first. Every tool stays in the list,
 * so a wrong guess costs a glance, not the tool. `matched` counts the likely
 * ones. `message` says when no tool does the job or none is a clear match.
 */
export function rankTools(query, tools) {
  const q = String(query ?? "").trim().slice(0, 512);
  const browse = { tools, matched: tools.length, message: "" };
  if (!q) return browse;
  if (isBareFilename(q, TOOLS_CATALOG)) return { tools, matched: 0, message: NO_TOOL.message };
  const byId = Object.fromEntries(tools.map(t => [t.id, t]));
  const { liveMatches, boundary, clear, strongCatalog } = searchCatalog(q, byId);
  // One clear job word is enough here, unless a rule says no tool does that job or the tool is hidden.
  const named = !strongCatalog && (!boundary || boundary === NO_TOOL) && boxWords(q);
  if (named && byId[named[0]]) {
    const first = named.map(id => byId[id]).filter(Boolean);
    return { tools: [...first, ...tools.filter(t => !first.includes(t))], matched: first.length, message: "" };
  }
  // Filler words browse in the usual order, even in a filtered list.
  if (!boundary && clear === undefined) return browse;
  const lower = q.toLowerCase();
  const first = liveMatches[0]?.id;
  const video = clear && ["add-captions", "edit-video", "reframe-video"].includes(first);
  const transcript = first === "transcribe";
  const intent = boundary || video || strongCatalog || transcript && transcriptionFirst(lower) ? null :
    cutsVideoSpeech(lower) ? "edit-video" : wantsVerticalVideo(lower) ? "reframe-video" : intentFor(q);
  // A hidden tool cannot lend its confidence to an unrelated result.
  if (boundary || intent && !byId[intent] ||
      !strongCatalog && /^(please )?(clone (\w+ ){0,2}voice|voice clon\w*)\b/.test(lower)) {
    return { tools, matched: 0, message: (boundary ?? NO_TOOL).message };
  }
  const likely = new Set(intent ? [byId[intent]] : []);
  for (const t of liveMatches) likely.add(byId[t.id]);
  // These phrases confirm a weak first choice without changing the order.
  const visual = first === "find-moments" && /\b(search|find) .*\b(video|footage) (for|where)\b/.test(lower);
  const written = transcript && /\b(verbatim|typed out|written out)\b/.test(lower);
  const message = intent || first && clear || visual || written || q.length < 3 ? "" : NO_TOOL.message;
  return { tools: [...likely, ...tools.filter(t => !likely.has(t))], matched: likely.size, message };
}
