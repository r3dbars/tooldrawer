// Shared by hosted search and the picker. A word like “video” might name the
// source, so look for the requested change before ranking a video tool.
const footage = /\b(?:videos?|mp4|mov|webm|footage|filmed|on camera|talking head|vlogs?|screen recordings?)\b/;
const cuts = "(?:cut\\w*|delet\\w*|remov\\w*|trim\\w*|edit\\w*|take|taking|strip|strike|drop|shorten\\w*|tighten\\w*|shrink|clos(?:e|ing)|snip|get rid of|gone)";
const spoken = "(?:words?|sentences?|phrases?|lines?|mistakes?|(?:re)?takes?|gaps?)";
// A fault in how someone talks is a sign wherever it stands: "I say um a lot. Can you cut those?"
const speechFault = /\b(?:u[mh]s?|fillers?|hesitat\w*|stumbl\w*|stutter\w*|misspoke|pauses?|silences?|dead air|(?:i|he|she|they) (?:say|says|said))\b/;
const cutSpeech = new RegExp("\\b(?:" + cuts + " (?:\\w+ ){0,5}" + spoken + "|" + spoken + " (?:\\w+ ){0,5}" + cuts +
  "|" + cuts + " (?:\\S+ ){0,5}(?:by|using|via|from|with) (?:\\w+ ){0,3}(?:transcript|text))\\b");
const cutAny = new RegExp("\\b" + cuts + "\\b");
export const otherVideoJob = /\b(?:transcribe|noise|noisy|rumble|hiss|hum|s audio|captions?|subtitles?|music|transitions?|effects?|overlays?|titles?|gifs?|dub\w*|merge|rotate|crop|stabili[sz]e)\b/;

/** True when a request asks to cut what was said out of a video, not out of sound alone. */
export const cutsVideoSpeech = (phrase) => footage.test(phrase) && !otherVideoJob.test(phrase) &&
  (cutSpeech.test(phrase) || speechFault.test(phrase) && cutAny.test(phrase));

// “My vertical video” describes a source. “Make a vertical video” asks for a result.
const words = (text) => " " + text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\bin(?:to)? the (?:picture|image)\b/g, "on the picture") + " ";
const clip = "(?:videos?|vids?|mp4|mov|webm|mkv|footage|films?|movies?|vlogs?|reels?|tiktoks?|shorts|(?<!audio |voice |sound )clips?|(?:screen|zoom) recordings?)";
const clipWord = new RegExp("\\b" + clip + "\\b");
const captionWord = /\b(?:caption(?:s|ed|ing)?|subtitl(?:es?|ed|ing)|subs)\b/;
const stillImage = /\b(?:photos?|pictures?|pics?|images?|selfies?|screenshots?|png|jpe?g)\b/;
const soundOnly = /\b(?:audio|podcasts?|mp3|m4a|wav|ogg|flac|aac|voice ?(?:memos?|notes?|mails?|messages?|recordings?|clips?))\b/;

// Changing a video's shape.
const videoWord = /\b(?:videos?|vids?|mp4|mov|webm|mkv|footage|films?|movies?|vlog|clips?|screen recordings?|zoom recordings?)\b/;
const upright = "(?:vertic(?:al|le)(?:ly)?|portrait|9(?: | ?x ?| by )16)";
const wide = "(?:horizontal(?:ly)?|landscape|wide ?screen|wide|sideways|16(?: | ?x ?| by )9|1920(?: | ?x ?| by )1080)";
const tallShape = new RegExp("\\b(?:" + upright + "|upright|1080(?: | ?x ?| by )1920|(?:it|video) (?:s )?tall|tall (?:version|copy|video|format|crop|cut|screen))\\b");
const wideShape = new RegExp("\\b" + wide + "\\b");
const shapeVerb = /\b(?:make|turn|convert|change|crop|cropped|resize|re ?format|reframe|fit|fill|put|export|switch|repurpose|adapt|split screen|stack(?:ed)?)\b/;
const shortPlace = /\b(?:tiktoks?|shorts|reels?|stories)\b/;
// "A vertical version", "9:16 crop", "I need it in portrait": the upright shape is the result asked for.
const uprightResult = new RegExp("\\b(?:" + upright + " (?:version|copy|crop|cut|split screen)|(?:need|want|get|give|have|save) (?:\\w+ ){0,5}(?:in|as) (?:an? )?" + upright + ")\\b");
// "My vertical video" is the file someone has. It asks for no change of shape.
const uprightInput = new RegExp("\\b(my|this|our|these|those|his|her|their) (?:" + upright + "|upright|tall) (?=(?:" + clip + "|recordings?)\\b)", "g");
// A change of shape asked for beside another job: "make it vertical and add captions".
const shapeChange = new RegExp("\\b(?:make|turn|convert|crop|change|switch|reframe) (?:(?!caption|subtitl|subs|transcri|for |of |with )\\w+ ){0,5}(?:" + upright + "|upright)\\b");
const whoIsShown = /\b(?:faces?|speakers?|whoever|person talking|both|each of us)\b/;
const otherShapeJob = /\b(?:photos?|pictures?|images?|thumbnails?|selfies?|headshots?|jpe?g|png|pdfs?|upscal\w*|enlarge|transcri\w*|smaller|compress|noise|noisy|(?:shoot|film|record) (?:a|my|in|some|vertical)|flip|mirror|rotate|narrat\w*|voice ?over|music|stack (?:\w+ ){0,2}(?:videos|clips)|without (?:the |any )?(?:u[mh]s?|fillers?|pauses?|silences?))\b/;
// Upright to wide is the opposite job, unless the wide video is named as the source or ruled out.
const uprightToWide = new RegExp("\\b(?:" + upright + "|upright) (?:(?!from|of|out|not|was|shot|filmed|recorded|crop)\\w+ ){0,4}(?:horizontal|landscape|wide ?screen|16(?: | ?x ?| by )9)\\b");
// Reframe Video saves 9:16 only.
const otherResult = new RegExp("\\b(?:square|1 1|4 5|(?:to|into|as) (?:an? )?" + wide + "|(?:make|turn) (?:\\w+ ){0,3}(?:" + clip + "|it|this) " + wide + ")\\b");
const pixelSize = /\b(?:\d{3,4}p|[48]k|hd|\d{3,4}(?: | ?x ?| by )\d{3,4})\b/;
// Fitting a place or a screen can also mean length, file size or sound.
const otherFit = /\b(?:\d+ (?:s|secs?|seconds?|mins?|minutes?|[mg]b)|too long|shorter|duration|length|time limit|storage|audio|sound|volume|voice|hiss|hum|echo)\b/;
const fitting = /\b(?:fit\w*|format\w*|re ?format\w*|re ?siz\w*|crop\w*|adapt|repurpose|adjust|dimensions|too wide|ready for)\b/;
const phoneShape = /\b(?:fit\w* (?:\w+ ){0,5}(?:phone|mobile) screens?|(?:fill\w*|full ?screen) (?:\w+ ){0,4}(?:phone|mobile)|(?:phone|mobile) (?:shaped?|sized?))\b/;
const cropping = /\b(?:crop\w*|zoom(?:s|ed|ing)? in)\b/;
const keepsInView = /\b(?:follow(?:s|ing)?(?! up)|tracks?(?= (?:the|my|me|whoever))|tracking|cent(?:er|re)(?:ed|s)?|(?:in|stays?|keep (?:\w+ ){1,3}in) (?:the )?(?:middle|frame|view|shot))\b/;
// "16:9 to 9:16" names a video's shapes even when nothing says "video". A page or a design can have them too.
const bothRatios = /\b16(?: | ?x ?| by )9\b.*\b9(?: | ?x ?| by )16\b/;
const otherCanvas = /\b(?:slides?|deck|presentation|wallpaper|posters?|banner|canvas|design|artwork)\b/;
const showsTalker = /\b(?:show\w*|follow\w*) (?:only |just )?(?:who|whoever)(?: is| s)? (?:talk|speak)\w*\b/;

/** True when a request asks for an upright copy of a video, not for help with one that is upright already. */
export function wantsVerticalVideo(request) {
  const original = words(request);
  const phrase = original.replace(/\bon the picture\b/g, "").replace(uprightInput, "$1 ");
  if (otherShapeJob.test(phrase) || uprightToWide.test(original)) return false;
  if ((captionWord.test(phrase) || cutsVideoSpeech(phrase)) && !shapeChange.test(phrase)) return false;
  const tall = tallShape.test(phrase);
  if (!tall && otherResult.test(phrase)) return false;
  if (/\b(?:auto ?)?re ?fram(?:e|es|ed|ing|er)\b/.test(phrase)) return true;
  if (/\b(?:vertical|portrait) crop\b/.test(phrase)) return true;
  const isWide = wideShape.test(phrase);
  const place = shortPlace.test(phrase);
  // Sound has no shape, so a recording with one is a video.
  const video = videoWord.test(phrase) || /\brecordings?\b/.test(phrase) && (tall || isWide || place);
  if ((video || /\bspeakers?\b/.test(phrase)) && cropping.test(phrase) && keepsInView.test(phrase)) return true;
  if (isWide && place || bothRatios.test(phrase) && !otherCanvas.test(phrase)) return true;
  if (!video && !place) return false;
  if (tall && (isWide || shapeVerb.test(phrase) || uprightResult.test(phrase) || whoIsShown.test(phrase) && /\bfollow\w*\b/.test(phrase) ||
      /^ (?:vertical|9 16) videos?(?: (?:converter|maker|editor|cropper))? $/.test(phrase))) return true;
  if (!video) return false;
  if (isWide && /\b(?:tall|fits? (?:on )?(?:a |my |the )?phone)\b/.test(phrase)) return true;
  if (/\b(?:aspect ratio|resize)\b/.test(phrase)) return !pixelSize.test(phrase);
  return !otherFit.test(phrase) && (phoneShape.test(phrase) || place && (fitting.test(phrase) || showsTalker.test(phrase)));
}

// Words to see on the picture, a file of them and a cut to what was said are different jobs.
const notWanted = /\b(?:no|not|without|skip|instead of|rather than) (?:(?:an?|the|my|just|any|on|in|as|making|saving|getting) )*(?:(?:separate|subtitle|caption|text) )?(?:files?|srt|vtt|transcripts?|video|screen)\b/g;
const textFile = /\b(?:srt|webvtt|vtt|txt|extract|transcri\w*|audio only|download subtitles|(?:captions?|subtitles?|separate|text) files?)\b/;
// Captions the video has already, or gets later, are not the job.
const captionsElsewhere = /\b(?:(?:my|this|the|our|these|already|existing) (?:captioned|subtitled)(?! (?:copy|version))|(?:before|after) (?:i |we )?(?:add\w* )?(?:the )?(?:caption|subtitl)\w*)\b/g;
const burnedIn = /\b(?:add|burn\w*|bak(?:e|ed|ing)|overlay|animated|hard ?(?:cod|sub)\w*|embed\w*|permanent\w*|karaoke|word by word|on ?screen|on the picture|visible|current word|open captions|captions on|captioned|subtitled|style captions|styled captions)\b/;
const onClip = new RegExp("\\b(?:on|onto|over|across|on top of) (?:\\w+ ){0,3}" + clip + "\\b");
const overPicture = new RegExp("\\b(?:(?:across|over|onto|top of|bottom of) (?:(?!in |from |of )\\w+ ){0,3}" + clip + "|on ?screen|on the picture)\\b");
const subtitled = new RegExp("\\b(?:subtitle (?:my|this|the|an?|our|these|every|each) (?:\\w+ ){0,4}" + clip + "|(?:subtitles?|subs) (?:on|onto|over|across) (?:\\w+ ){0,3}" + clip + "|" + clip + " needs? (?:captions|subtitles|subs))\\b");
// Where "captions for my ..." means words on the picture. A plain "clip" may be sound.
const postedVideo = /\b(?:videos?|mp4|mov|webm|footage|reels?|tiktoks?|shorts|movie|vlog|film)\b/;
const spokenWords = /\b(?:words?|text|speech|dialogue|what (?:\w+ ){1,3}(?:say|says|saying|said))\b/;
const isSpoken = /\b(?:say|says|saying|said|speaks?|speaking|spoken|speech|talks?|talking|dialogue)\b/;
const asSpoken = /\b(?:as|while|when|in time with|in sync with) (?:\w+ ){0,3}(?:say|speak|talk|spoken|voice)\w*\b/;
const withoutSound = /\b(?:deaf|hard of hearing|muted?|sound off|(?:without|no) (?:the )?sound)\b/;
const showing = /\b(?:put|show\w*(?! (?:me|us)\b)|display\w*|overlay|appear\w*|pop up|visible|readable|highlight\w*|light up)\b/;

/** True when a request asks for a copy of a video with its words on the picture. */
export function wantsCaptionedVideo(request) {
  const phrase = words(request).replace(notWanted, "").replace(captionsElsewhere, "");
  if (textFile.test(phrase)) return false;
  const video = clipWord.test(phrase);
  if (!video && (soundOnly.test(phrase) || stillImage.test(phrase.replace("on the picture", "")))) return false;
  if (captionWord.test(phrase)) {
    return burnedIn.test(phrase) || subtitled.test(phrase) || showing.test(phrase) && onClip.test(phrase) ||
      postedVideo.test(phrase) && /\b(?:captions?|captioning)\b/.test(phrase) && !/\b(?:closed|download|copy|remove|separate|export text)\b/.test(phrase);
  }
  // The same result without the word "captions".
  if (!video || cutsVideoSpeech(phrase)) return false;
  if (/\bread along\b/.test(phrase)) return true;
  const silent = withoutSound.test(phrase);
  if (silent && /\b(?:viewers?|audience|watch\w*)\b/.test(phrase) && /\b(?:read|reading)\b/.test(phrase)) return true;
  if (!spokenWords.test(phrase) || !silent && !isSpoken.test(phrase)) return false;
  return overPicture.test(phrase) || showing.test(phrase) && (silent || onClip.test(phrase) || asSpoken.test(phrase) ||
    /\b(?:in|inside) (?:the |my |this )?(?:video|clip|mp4)\b/.test(phrase));
}

// "Caption generator" can mean words on a video or a file of them. A file, a sound or a still
// image settles which.
const notOnVideo = /\b(?:text|files?|download|closed|recordings?|time ?stamp\w*|(?:in)?to speech)\b/;
export function plainCaptions(request) {
  const phrase = words(request);
  return /\bcaption(?:s|ed|ing)?\b/.test(phrase) && ![textFile, soundOnly, stillImage, notOnVideo].some((other) => other.test(phrase));
}

// "Subtitles for my video" can mean a file or words on the picture. Both are worth listing.
export function captionsOrFile(request) {
  const phrase = words(request);
  return captionWord.test(phrase) && clipWord.test(phrase) && !textFile.test(phrase);
}
