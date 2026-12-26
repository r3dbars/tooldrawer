// More jobs no ToolDrawer tool can finish, checked by find_tool after the
// rules in search-boundary.js. They live here, outside the browser bundles,
// to keep the self-contained chat panel under its size budget. Same rule shape:
// a fixed id, a plain message that starts "ToolDrawer can't", related tools
// in `instead`, and a test over the lowercased words of the request.
// `sideJob: true` marks a rule that often names only a side request ("and
// summarize it", "for a collage") or a phrasing a real job can share ("explain
// these steps", "look up a line"): find_tool lets a strong sign of a tool's own
// job win over it when the word model agrees (src/worker/find-tool-search.js).

import { wantsCaptionedVideo, wantsVerticalVideo } from "./video-intent.js";
import { MAX_SPEAKERS } from "./limits.js";

// Words that show a request is about a file or recording the person has.
const boundaryHasInput = /\b(?:photos?|pictures?|pics?|images?|pdfs?|files?|recordings?|audio|video|screenshots?|scans?|documents?|transcripts?|clips?|attached|uploaded|mp3|mp4|wav|png|jpe?g|csv|srt|notes|survey|feedback|draft)\b/;
const boundaryVideo = /\b(?:videos?|mp4|mov|m4v|webm|mkv|footage|film|movie|reels?|vlogs?)\b/;

// What each tool makes. find_tool shows it as `makes` in the `instead` list,
// where an agent must see the result and its limits, not a slogan.
export const toolResults = {
  voice: "A WAV of pasted English text read aloud",
  transcribe: "Text from an English recording saved as a file, or SRT and VTT with the local command",
  "clean-audio": "A WAV of a recording with less background noise or shorter pauses",
  cutout: "A transparent PNG of the main subject of one photo, or of one video frame saved as an image",
  upscale: "A PNG up to three times larger of one small image, or of one video frame saved as an image",
  "add-captions": "An English video with permanent captions",
  "edit-video": "A new video without the words, ums and long pauses deleted from its English transcript",
  "reframe-video": "A vertical 9:16 copy of a wide video that follows the speaker",
  "find-moments": "Ranked video timestamps, thumbnails and optional MP4 clips matching a visual query, photo or highlight signals",
  "identify-speakers": `Speaker-labeled turns and speaking-time stats saved as JSON, SRT, VTT or TXT (up to ${MAX_SPEAKERS} speakers)`,
  "remove-music": "A clean voice-only stereo WAV (or stream-copied video without music) separated from background music",
};

// One frame of a video is an image, and the image tools take those.
const boundaryStill = /\b(?:frames?|stills?|screenshots?|thumbnails?|screen ?grabs?|snapshots?|photos?|pictures?|images?|pics?|png|jpe?g|posters?|covers?|scans?|negatives?|film (?:camera|grain))\b/;
// The sound of a video is a recording, and Clean Up Audio / Remove Background Music take that.
const boundarySound = /\b(?:audio|sounds?|voices?|vocals?|speech|dialogue|noise|noisy|hiss|hum|echo|chatter|talking(?! head)|traffic|wind|music|soundtracks?|songs?|tunes?|scores?|bgm|backing tracks?|instrumentals?)\b/;

const boundaryDataFile = "xlsx?|xls|csv|tsv|json|xml|yaml|vcf|vcard|docx?|odt|rtf|epub|mobi|html|ods|numbers|markdown";

export const moreBoundaryRules = [
  {
    id: "youtube",
    message: "ToolDrawer can't fetch transcripts or videos from YouTube.",
    test: (q) =>
      /\b(?:youtube|youtu ?be)\b/.test(q) &&
      (/\b(?:transcript|transcrib\w*|text|download|fetch|pull|get|extract|url|link|watch)\b/.test(q) ||
        // "Add captions" and "captions for my YouTube Short" are about a video the person has.
        /\b(?:captions?|subtitles?)\b/.test(q) && !/\b(?:add|burn\w*) (?:\w+ ){0,2}(?:captions?|subtitles?)\b|\b(?:captions?|subtitles?) (?:(?!(?:of|off|from|in|this|that|the)\b)\w+ ){1,3}youtube\b/.test(q)) &&
      !/\b(?:voice ?over|narrat\w*|read aloud|speak|tts|music|soundtrack|song|bgm|backing track|instrumental)\b/.test(q),
  },
  {
    id: "web-media",
    message: "ToolDrawer can't fetch audio, video or images from a web address.",
    instead: ["transcribe"],
    test: (q) =>
      /\b(?:transcri\w*|captions?|subtitles?|download\w*|text)\b/.test(q) &&
      !/\b(?:aloud|out loud|audio of|online (?:video )?course)\b/.test(q) &&
      (/\b(?:https?|www|urls?|(?:web|internet) (?:address|page|site)|online video|(?:from|at|on) (?:an? |the |this |that |my )?(?:website|webpage))\b/.test(q) ||
        /\b(?:from|at|of|in|on|behind) (?:this|that|a|the) link\b/.test(q)) &&
      !/\b(?:without|no) (?:\w+ ){0,3}(?:website|url|link)\b/.test(q),
  },
  {
    // Before the photo rules: these name an image job on a moving picture.
    id: "video-background",
    message: "ToolDrawer can't remove or replace the background of a video.",
    instead: ["cutout"],
    test: (q) =>
      boundaryVideo.test(q) && !boundaryStill.test(q) && !boundarySound.test(q) &&
      /\b(?:(?:remove|erase|delete|replace|change|blur|drop|strip|swap|get rid of) (?:\w+ ){0,3}(?:background|backdrop|bg)|(?:background|bg) (?:remov|eras|replac)\w*|transparent)\b/.test(q),
  },
  {
    id: "video-upscale",
    message: "ToolDrawer can't upscale or sharpen video.",
    instead: ["upscale"],
    test: (q) =>
      boundaryVideo.test(q) && !boundaryStill.test(q) && !boundarySound.test(q) &&
      // "Make this video 1080p vertical" is a change of shape, which Reframe Video does.
      !((/\b(?:vertical|portrait)\b/.test(q) || wantsVerticalVideo(q)) && !/\b(?:upscal\w*|enlarge\w*|sharpen\w*)\b/.test(q)) &&
      /\b(?:upscal\w*|enlarge\w*|sharpen\w*|unblur|super ?resolution|(?:increase|improve|raise|boost) (?:\w+ ){0,3}resolution|(?:(?:to|in|into)|make (?:\w+ ){0,2}(?:videos?|footage|film|movie|reel)) (?:hd|4k|8k|1080p?|2160p?)|higher res\w*)\b/.test(q),
  },
  {
    id: "image-text",
    message: "ToolDrawer can't read text out of images, scans or PDFs.",
    test: (q) =>
      /\bocr\b|\b(?:images?|photos?|pictures?|pics?|screenshots?|scans?|jpe?g|png) (?:in)?to (?:editable |plain )?(?:text|words)\b/.test(q) ||
      (/\b(?:copy|extract|read|get|pull|grab|lift|recogni[sz]e|convert|turn|type (?:up|out)) (?:\w+ ){0,5}(?:text|words|writing|numbers)\b/.test(q) &&
        /\b(?:scans?|scanned|screenshots?|photos?|photographed|pictures?|images?|receipts?|handwrit\w*|whiteboard|pdfs?|sign|label|jpe?g|png)\b/.test(q) ||
        /\b(?:transcribe|digiti[sz]e|type (?:up|out)) (?:\w+ ){0,4}(?:scans?|scanned|screenshots?|photos?|pictures?|images?|receipts?|handwrit\w*|whiteboard|pdfs?)\b/.test(q)) &&
      !/\b(?:audio|recordings?|voice|spoken|speech|video|podcast|interview|lecture|meeting|call|memos?|mp3|wav|m4a|narration|aloud|out loud|to me|background|transparent|bigger|larger|upscal\w*|enlarge|sharp\w*|blurry|readable|legible|resolution|cut ?out|sticker)\b/.test(q),
  },
  {
    id: "object-removal",
    message: "ToolDrawer can't erase a person or object from a photo.",
    test: (q) =>
      /\b(?:remove|erase|delete|take out|get rid of|edit out|paint out) (?:\w+ ){0,3}(?:strangers?|people|persons?|man|woman|guy|girl|boy|ex|tourists?|passers ?by|photo ?bombers?|crowds?|cars?|wires?|power lines?|poles?|trash|watermarks?|logos?|date stamps?|timestamps?|glare|reflections?|shadows?|blemish\w*|pimples?|acne|wrinkles?|scratch(?:es)?|objects?) (?:\w+ ){0,3}(?:from|in|out of|off|behind|on) (?:\w+ ){0,4}(?:photos?|photographs?|pictures?|pics?|images?|selfies?|shots?|portraits?|headshots?)\b/.test(q) &&
      !/\b(?:background (?:of|from|behind)|backdrop|transparent|cutout|everything (?:else|behind)|sticker)\b/.test(q),
  },
  {
    id: "video-record",
    message: "ToolDrawer can't record video or your screen.",
    test: (q) => /^ (?:(?:please|can you|could you|help me|how do i|i want to) ){0,2}(?:record|film|capture) (?:(?:a|my|the|short|quick|new) ){0,3}(?:videos?|screen|webcam)\b/.test(q) &&
      !/\b(?:transcri\w*|text|words)\b/.test(q),
  },
  {
    id: "video-overlay",
    message: "ToolDrawer can't add titles, text or logos to a video.",
    test: (q) =>
      boundaryVideo.test(q) &&
      !wantsCaptionedVideo(q) &&
      /\b(?:add|adding|put|insert|overlay) (?:\w+ ){0,3}(?:titles?|title card|text|logos?|watermarks?|lower thirds?|emojis?)\b/.test(q),
  },
  {
    id: "video-object",
    message: "ToolDrawer can't erase a person or object from a video.",
    test: (q) =>
      /\b(?:remove|erase|delete|blur|hide|paint out|get rid of) (?:\w+ ){0,3}(?:strangers?|people|persons?|man|woman|faces?|crowds?|cars?|watermarks?|logos?|objects?) (?:\w+ ){0,2}(?:from|in|out of) (?:\w+ ){0,3}(?:videos?|mp4|mov|footage|film|movie|reels?|vlogs?)\b/.test(q),
  },
  {
    id: "document-edit",
    message: "ToolDrawer can't edit documents or text.",
    test: (q) =>
      /\b(?:cut|delete|remove|take out|strike|edit) (?:\w+ ){0,3}(?:words?|sentences?|phrases?|lines?|paragraphs?) (?:\w+ ){0,2}(?:from|in|out of|of) (?:\w+ ){0,2}(?:word doc\w*|documents?|docx?|essays?|emails?|letters?|pdfs?|articles?|resume)\b/.test(q) &&
      !/\b(?:videos?|mp4|mov|footage|audio|recordings?|aloud|narrat\w*|read)\b/.test(q),
  },
  {
    id: "duplicate-files",
    message: "ToolDrawer can't find or delete duplicate files or photos.",
    test: (q) => /\b(?:find|delete|remove|clean up) (?:\w+ ){0,3}duplicate (?:photos|pictures|images|files|songs|videos)\b/.test(q),
  },
  {
    id: "file-format",
    message: "ToolDrawer can't convert file formats.",
    test: (q) => {
      const pair = q.match(new RegExp(String.raw`\b(${boundaryDataFile})(?: (?:files?|ebooks?|books?|documents?|workbooks?|resumes?|contacts?)){0,2} (?:(?:in)?to|as) (?:an? )?(${boundaryDataFile}|pdf)\b`));
      return Boolean(pair && pair[1] !== pair[2]) || /\b(?:cad|dwg|dxf|autocad)\b/.test(q);
    },
  },
  {
    id: "pdf-pages",
    message: "ToolDrawer can't split, rotate, sign or unlock PDFs, or change their pages.",
    test: (q) =>
      /\b(?:pdfs?|documents?|contract|agreement|pages?)\b/.test(q) &&
      /\b(?:split (?:the |this |a |my )?(?:\w+ )?pdfs?|split (?:\w+ ){0,5}into (?:separate|individual|single) (?:files|pages|pdfs)|rotate|reorder|rearrange|unlock|locked|encrypt|decrypt|password|(?:add|insert|put) (?:\w+ ){0,2}page numbers?|number the pages|bates|e ?sign|sign (?:the |a |my |this )?(?:pdf|document|contract|agreement|form)|(?:add|insert|put) (?:\w+ ){0,3}signature|(?:delete|remove|insert|extract) (?:\w+ ){0,2}pages?|watermark)\b/.test(q) &&
      !/\b(?:redact|black out|hide|mask|cover|blur|listen\w*|hear|aloud|audio|narrat\w*|wav|mp3|commute)\b/.test(q),
  },
  {
    id: "photo-edit",
    message: "ToolDrawer can't add a watermark to photos.",
    test: (q) => /\b(?:add|put|place|stamp|apply|overlay) (?:\w+ ){0,4}watermarks?\b/.test(q),
  },
  {
    id: "photo-edit",
    sideJob: true,
    message: "ToolDrawer can't resize, crop, filter or retouch photos.",
    test: (q) =>
      /\b(?:resiz\w*|crop|re ?fram\w*|rotate|flip (?:it|this|the|them|horizontally|vertically|image|photo|picture)|colori[sz]e|red ?eye|filters?|luts?|presets?|colou?r grad\w*|vintage (?:filter|look|effect|preset)|watermark\w*|collage|face ?swap|swap (?:\w+ )?faces|age filter|look (?:\d+ years )?(?:older|younger)|whiten|smooth (?:\w+ )?skin|skin retouch\w*|replace (?:\w+ ){0,3}sky|sky replac\w*|white balance|exposure|brightness|contrast|saturation|make (?:it|the \w+) (?:blue|brighter|darker|warmer|cooler|pop)|meme|text overlay|straighten (?:\w+ )?horizon|horizon)\b/.test(q) &&
      // "Landscape", "portrait" and "in the picture" are also said of a video, which Reframe Video changes.
      !wantsVerticalVideo(q) && !(boundaryVideo.test(q) && !boundaryStill.test(q) && /\b(?:landscape|portrait)\b/.test(q)) &&
      /\b(?:photos?|pictures?|pics?|images?|jpe?g|png|webp|selfies?|portraits?|landscape)\b/.test(q) &&
      !/\b(?:white ?board|board|product|listing|shop|store|marketplace|square|corners|upscal\w*|enlarge|bigger|larger|\d ?x|double|triple|times|pdfs?|figures?|charts?|exhibits|tables|graphs|transparent|background|cut ?out|isolate|sticker)\b/.test(q),
  },
  {
    id: "media-edit",
    message: "ToolDrawer can't add effects to video or audio, such as speed changes, transitions, music or stabilizing.",
    test: (q) =>
      // Looking for a subject in frames is visual search. Exporting frames is a different job.
      (/\b(?:(?:every|each|all|individual) frames?|frames? (?:from|of))\b/.test(q) &&
        !/\b(?:search|find|locate|scan) (?:\w+ ){0,3}frames? (?:\w+ ){0,5}(?:showing|matching|containing|with|for|where)\b/.test(q) ||
        /\b(?:stabiliz\w*|shaky|slow ?mo\w*|slow motion|speed (?:it )?up|\d(?:\.\d)?x speed|playback speed|crossfade|transitions?|green ?screen|chroma ?key|colou?r grad\w*|(?:merge|join|stitch|combine) (?:\w+ ){0,3}(?:videos?|clips|mp4s?|mp3s|audio files|tracks|songs|recordings)|dub\w*|lip ?sync|reverse (?:the |a |my |this )?(?:video|clip)|play\w* (?:\w+ ){0,3}(?:backwards?|in reverse)|loudness|lufs|normali[sz]e (?:\w+ ){0,2}(?:volume|loudness|audio)|(?:move|shift|nudge|offset|delay) (?:it |them |the \w+ )?(?:forward|back|backward|earlier|later) (?:by )?(?:\d+|a|one|two|three|half|five|ten)|out of sync|(?:bring|turn|raise|boost|level) (?:\w+ ){0,3}volume|volume (?:\w+ ){0,3}(?:consistent|level|louder)|too quiet)\b/.test(q)) &&
      /\b(?:videos?|clips?|mp4|mov|footage|film|movie|vlogs?|recordings?|podcast|audio|lecture|episode|track|songs?|reel)\b/.test(q) ||
      (/\b(?:videos?|screen recordings?|clips?|mp4|mov|footage) (?:\w+ ){0,6}(?:in)?to (?:an? )?(?:animated |looping )?gifs?\b/.test(q) ||
        /\b(?:make|create|turn|export|save|generate) (?:an? )?(?:animated |looping |short )?gifs? (?:from|of|out of) (?:\w+ ){0,3}(?:videos?|clips?|footage|mp4|mov|screen recordings?)\b/.test(q)) &&
      !/\b(?:dumpling|selfie|face|expressions?|sticker)\b/.test(q),
  },
  {
    id: "make-audio",
    message: "ToolDrawer can't make or analyze music, clone or change voices or name a song.",
    test: (q) =>
      /\b(?:(?:compose|generate|create|make|write) (?!(?:\w+ ){0,2}(?:a ?capp?ella|instrumental|vocals?) (?:\w+ ){0,2}from )(?:\w+ ){0,4}(?:music|song|beat|jingle|soundtrack|melody|sound effects?|sfx|whoosh)|royalty ?free|clone (?:\w+ )?voice|voice clon\w*|(?:copy|clone|replica|model|ai version|imitation) of (?:\w+ ){1,3}voice|(?:imitate|impersonate|mimic|recreate|deepfake) (?:\w+ ){0,5}(?:voice|actor|singer|president|celebrity|sounds?|speech)|voice sound like an? (?!studio|pro |professional|clean|real)|(?:sounds?|talk|speak|say|read|narrate) (?:\w+ ){0,5}(?:like|as|in the voice of) (?:\w+ ){0,3}(?:famous|celebrity|celebrities|singer|politician|president|chipmunk)|sounds? (?:\w+ ){0,3}like (?:\w+ ){0,3}(?:actors?|actress|robot|cartoon|character)|my voice (?:model|clone)|custom voice|train (?:a |my |an? ai )?voice|(?:voice|sounds?) (?:\w+ ){0,3}exactly like me|voice changer|change (?:\w+ )?(?:voice|pitch)|pitch (?:up|down|shift\w*)|semitones?|deeper voice|sound deeper|(?:identify|name|recogni[sz]e) (?:the |this |a )?(?:name of (?:the |this |a )?)?song|name of (?:the |this |a )?song|title of (?:the |this |a )?(?:song|tune|track)|what song|bpm|tempo|beats per minute|musical key|(?:key|chords?) of (?:the |a |this |my )?(?:song|track|tune))\b/.test(q),
  },
  {
    id: "make-image",
    message: "ToolDrawer can't generate images, logos or art.",
    test: (q) =>
      /\b(?:generate (?:\w+ ){0,3}(?:image|picture|photo|art|artwork|logo|illustration|icon)|ai (?:art|image|picture)|art generator|image generator|text to image|(?:make|create|design|draw) (?:me )?(?:an? )?(?:new )?(?:logo|icon|favicon|illustration|painting)(?! (?:background|transparent))|realistic (?:render\w*|image)|rendered image|vectori[sz]\w*|(?:in)?to (?:an? )?svg|favicon)\b/.test(q) &&
      !/\b(?:depth (?:map|image)|colou?ring|line ?art|trac(?:e|ing)|outlines?|stencil|activity (?:page|sheet))\b/.test(q),
  },
  {
    // The summary is the job here, whatever the words came from.
    id: "writing",
    message: "ToolDrawer can't write, summarize or proofread text.",
    test: (q) => /^ (?:(?:please|can you|could you|help me) )?summari[sz]e (?:\w+ ){0,3}(?:transcripts?|text|documents?|articles?|notes|pdfs?|emails?|reports?|papers?)\b/.test(q),
  },
  {
    id: "writing",
    sideJob: true,
    message: "ToolDrawer can't write, summarize or proofread text.",
    test: (q) =>
      /\b(?:summari[sz]\w*|(?:write|give|make|create) (?:me )?an? (?:\w+ ){0,2}summary|bullet points|action items|tl ?dr|proofread\w*|grammar|spell ?check\w*|spelling (?:mistakes|errors)|(?:fix|correct) (?:\w+ ){0,2}typos?|paraphrase|rewrite|write (?:a|an|me|my) (?:\w+ ){0,3}(?:letter|email|essay|post|poem|story|bio|caption for|reply)|draft (?:a|an) (?:\w+ ){0,2}(?:email|letter|reply|post))\b/.test(q) &&
      !/\b(?:themes?|counts?|survey|feedback|reviews|responses|what customers (?:are saying|say)|aloud|out loud|by ear|listen|hear|read (?:it|this|my) (?:\w+ )?(?:to me|back)|so (?:i|we|they) can (?:\w+ ){0,4}(?:summari[sz]e|fix|edit|proofread|rewrite)|restore)\b/.test(q),
  },
  {
    id: "file-repair",
    message: "ToolDrawer can't repair or recover damaged files.",
    test: (q) => /\b(?:(?:repair|recover|fix|restore|rescue) (?:\w+ ){0,3}(?:corrupt\w*|broken|damaged|truncated)|corrupt(?:ed)? (?:\w+ )?(?:file|video|mov|mp4|pdf|zip|archive|photo))\b/.test(q),
  },
  {
    id: "subtitle-track",
    message: "ToolDrawer can't add a selectable subtitle track to a video.",
    test: q => /\b(?:srt|vtt|webvtt|subtitles?|captions?)\b/.test(q) && /\b(?:selectable|optional|switchable) (?:subtitle |caption )?track\b/.test(q),
  },
  {
    id: "subtitle-timing",
    message: "ToolDrawer can't shift or retime existing subtitles.",
    test: (q) =>
      /\b(?:shift|offset|delay|retime|re ?sync|move|nudge) (?:\w+ ){0,4}(?:timestamps?|timings?|time ?codes?|cues?|subtitles?|captions?|subs)\b/.test(q) &&
      /\b(?:forward|back|backward|later|earlier|by \d|seconds?|ms|milliseconds?)\b/.test(q),
  },
  {
    id: "spreadsheet-edit",
    message: "ToolDrawer can't edit spreadsheets, merge workbooks or write formulas.",
    test: (q) =>
      (/\b(?:excel|sheets?) formulas?|formulas? (?:in|for) (?:excel|sheets|a spreadsheet)|vlookup|xlookup|pivot tables?|macros?\b/.test(q) ||
        /\b(?:merge|join|combine|append|split) (?:\w+ ){0,3}(?:excel|workbooks?|spreadsheets?|sheets|xlsx|tabs)\b/.test(q)) &&
      !/\b(?:receipts?|scan\w*|photo\w*|pictures?|images?|pdfs?|printed|contacts?|duplicates?|dupes|address book)\b/.test(q),
  },
  {
    id: "file-security",
    message: "ToolDrawer can't add or remove passwords or encryption on files.",
    test: (q) => /\b(?:password protect\w*|(?:add|put|set) (?:a )?password (?:on|to)|encrypt\w*|decrypt\w*|(?:remove|crack|bypass) (?:the |a )?password|unlock (?:\w+ ){0,2}(?:file|pdf|spreadsheet|workbook|zip|document|excel))\b/.test(q),
  },
  {
    id: "metadata",
    message: "ToolDrawer can't read, change or remove file metadata, such as a photo's GPS location.",
    test: (q) => /\b(?:exif|metadata|meta data|creation date|last modified|date modified|file author|geotag\w*|gps (?:data|tags?|info\w*|coordinates|location|position))\b/.test(q),
  },
  {
    id: "video-trim",
    // Cutting by what was said is Edit Video's job. Cutting by the clock is not.
    message: "ToolDrawer can't trim a video to exact times.",
    instead: ["edit-video"],
    test: (q) =>
      boundaryVideo.test(q) &&
      /\b(?:trim|cut|chop|shave|shorten|remove|drop) (?:\w+ ){0,9}(?:seconds?|secs?|minutes?|mins?|intro|outro|ending|beginning|start|end)\b/.test(q) &&
      /\b(?:(?:first|last|opening|final|initial) (?:\d+|few|couple|two|three|five|ten|half|seconds?|minutes?)|\d+ (?:seconds?|secs?|minutes?|mins?)|(?:export|save|keep|render) (?:\w+ ){0,3}(?:video|mp4|mov|clip))\b/.test(q) &&
      !/\b(?:quote|audio file|sound file|wav|mp3|transcripts?|words?|phrases?|sentences?|fillers?|ums?|uhs?|hesitations?|stumbles?|dead air|silences?|pauses?|takes|thumbs?|captions?|subtitles?|noise)\b/.test(q),
  },
  {
    id: "media-format",
    message: "ToolDrawer can't convert audio or video formats or save a video's whole audio track.",
    test: (q) =>
      /\b(?:extract|rip|pull|strip|separate|get|save|export|grab) (?:\w+ ){0,2}(?:audio|sound)(?: track)? (?:from|out of|off) /.test(q) &&
      /\b(?:mp3|m4a|wav|aac|audio file|audio track|soundtrack)\b/.test(q) &&
      !/\b(?:transcri\w*|quotes?|text|words|captions?|subtitles?|noise|clean|moment|part|bit|line|sentence|clip)\b/.test(q),
  },
  {
    id: "make-chart",
    message: "ToolDrawer can't make charts, graphs or infographics from data.",
    test: (q) =>
      /\binfographics?\b/.test(q) ||
      /\b(?:make|create|build|draw|plot|generate|design|chart|graph|visuali[sz]e) (?:me )?(?:an? |some |the )?(?:\w+ ){0,2}(?:charts?|graphs?|plots?|dashboards?)? ?(?:from|of|for|with|showing|using) (?:\w+ ){0,3}(?:data|numbers|csv|spreadsheet|excel|xlsx|values|sales|stats|statistics|metrics|results|figures)\b/.test(q) &&
      /\b(?:charts?|graphs?|plots?|dashboards?|visuali[sz]e|chart|graph)\b/.test(q) &&
      !/\b(?:pdfs?|report|paper|pages?|document|scans?|out of|images? of|as (?:images?|pictures?|pngs?))\b/.test(q),
  },
  {
    id: "shopping",
    sideJob: true,
    message: "ToolDrawer can't shop, book or compare prices online.",
    test: (q) =>
      /^ (?:please |can you |could you |help me |pls )?(?:buy|purchase|order(?! (?:my|these|them|this|those|it|our|by)\b)|reorder|book|reserve|shop for|find (?:me )?(?:an? |the )?(?:cheap|cheapest|best (?:deal|price)))\b/.test(q) ||
      /\b(?:compare|find|check|cheapest|lowest|best) (?:\w+ ){0,2}prices? (?:for|of|on) (?:an? |new |used )/.test(q),
  },
  {
    id: "question",
    sideJob: true,
    message: "ToolDrawer can't answer general questions, explain topics or do math.",
    test: (q) =>
      /^ (?:please |can you |could you |help me |pls )?(?:explain|teach me|solve|calculate|compute|recommend|suggest|what is the difference|what s the difference|how (?:does|do) (?:\w+ ){1,4}work|how (?:do|can|should) i (?:clean|wash|boil|cook|repair|unclog|get (?:\w+ ){0,3}stains? out)|why (?:does|do|is|are)|what can i (?:cook|make|eat|buy|do)|which \w+ (?:\w+ )?should i (?:buy|get|choose|pick)|is it (?:better|worth|safe|ok)|should i|how (?:many|much) \w+ (?:is|are|in|does|do)|look up|meal plan|plan (?:a|my|the) (?:\w+ ){0,2}(?:trip|weekend|day|itinerary|meal|vacation|party|holiday)|track (?:my |the |a )?(?:parcel|package|order|shipment))\b/.test(q) &&
      !boundaryHasInput.test(q) ||
      /\b(?:what can i (?:cook|make for (?:dinner|lunch|breakfast)|eat)|meal plan)\b/.test(q) ||
      /\b(?:recipes? for|exchange rates?|currency conversion|fx (?:quotes?|rates?))\b/.test(q) && !boundaryHasInput.test(q),
  },
  {
    id: "code",
    message: "ToolDrawer can't write or fix code.",
    test: (q) =>
      /\b(?:python|javascript|typescript|java|sql|regex|regular expression|git|merge conflict|deploy (?:a |an |my |the )?(?:\w+ )?(?:app|site|server|service|code|website)|docker|kubernetes|vps|api|typeerror|nonetype|exception|stack trace|compile|unit tests?|src|node app|app ts|app js)\b/.test(q) &&
      !/\b(?:screenshots?|screen grabs?|screen captures?|bug report|support ticket|messages|chat|conversation|thread|context)\b/.test(q),
  },
  {
    id: "make-video",
    message: "ToolDrawer can't turn scripts into videos or assemble slideshows.",
    test: (q) =>
      /\b(?:generate|create|make|produce|render) (?:\w+ ){0,3}(?:slideshows?|videos? (?:from|using|based on) (?:\w+ ){0,3}(?:script|text|prompt))\b/.test(q) ||
      /\b(?:turn|convert) (?:\w+ ){0,5}(?:script|text|prompt|slides?) (?:in)?to (?:\w+ ){0,3}(?:videos?|slideshows?)\b/.test(q),
  },
  // An input noun alone can look like a perfect match. Check the requested
  // action first, without treating a later destination as the job itself.
  {
    id: "external-action",
    message: "ToolDrawer can't send, schedule, publish or manage files in other services.",
    test: (q) =>
      /^ (?:(?:please|can you|could you|would you|help me) ){0,2}(?:(?:schedule|reschedule|cancel|pay|subscribe|notify|remind|invite|sync|crawl)\b|back up (?:\w+ ){1,6}(?:to|onto|on|in) (?:\w+ ){0,3}(?:cloud|drive|folder|server|storage|disk)\b|scrape (?!.*\b(?:cc|captions?|subtitles?|transcript)\b)|(?:send|email|upload|publish|post) (?:\w+ ){1,5}(?:to|on|into) )/.test(q) &&
      !/\b(?:but|before|first|so i can|so we can)\b/.test(q),
  },
  {
    id: "file-management",
    message: "ToolDrawer can't rename, move, archive or delete files on your device.",
    test: (q) =>
      /\b(?:rename|move|delete|zip|unzip|archive|organize|organise|sort) (?:\w+ ){0,4}(?:files|folders|directories|into folders|by (?:date|size|extension))\b/.test(q),
  },
  {
    id: "document-statistics",
    message: "ToolDrawer can't count words or characters in a file.",
    test: (q) => /\b(?:count (?:all |the )?(?:words|characters) in|(?:word|character) count (?:of|for)|how many (?:words|characters) are in)\b/.test(q),
  },
  {
    id: "analysis",
    message: "ToolDrawer can't predict outcomes, identify people or perform statistical analysis.",
    test: (q) =>
      /\b(?:forecast|predict|project|estimate) (?:\w+ ){0,3}(?:sales|revenue|prices?|demand|profits?|expenses|weather|traffic|attendance|growth|budget|costs?)\b/.test(q) ||
      /\b(?:sentiment (?:analysis|scores?|of|for|in)|analy[sz]e (?:\w+ ){0,3}sentiment|classify (?:\w+ ){0,3}by sentiment|linear regression|correlation (?:between|matrix)|standard deviation|confidence intervals?|facial recognition|face recognition|identify (?:\w+ ){0,2}(?:people|person|species|breed|plant|bird|landmark)|who is (?:this|in this) (?:photo|picture|image))\b/.test(q),
  },
];
