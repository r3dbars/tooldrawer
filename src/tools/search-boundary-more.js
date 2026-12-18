// More jobs no ToolDrawer tool can finish, checked by find_tool after the
// rules in search-boundary.js. They live here, outside the browser bundles,
// to keep the self-contained chat panel under its size budget. Same rule shape:
// a fixed id, a plain message that starts "ToolDrawer can't", related tools
// in `instead`, and a test over the lowercased words of the request.

const boundaryDataFile = "xlsx?|xls|csv|tsv|json|xml|yaml|vcf|vcard|docx?|odt|rtf|epub|mobi|html|ods|numbers|markdown";

export const moreBoundaryRules = [
  {
    id: "duplicate-files",
    message: "ToolDrawer can't find or delete duplicate files or photos.",
    instead: [],
    test: (q) => /\b(?:find|delete|remove|clean up) (?:\w+ ){0,3}duplicate (?:photos|pictures|images|files|songs|videos)\b/.test(q),
  },
  {
    id: "file-format",
    message: "ToolDrawer can't convert file formats.",
    instead: [],
    test: (q) => {
      const pair = q.match(new RegExp(String.raw`\b(${boundaryDataFile})(?: (?:files?|ebooks?|books?|documents?|workbooks?|resumes?|contacts?)){0,2} (?:in)?to (?:an? )?(${boundaryDataFile}|pdf)\b`));
      return Boolean(pair && pair[1] !== pair[2]);
    },
  },
  {
    id: "pdf-pages",
    message: "ToolDrawer can't split, rotate, sign or unlock PDFs, or change their pages.",
    instead: [],
    test: (q) =>
      /\b(?:pdfs?|documents?|contract|agreement|pages)\b/.test(q) &&
      /\b(?:split (?:the |this |a |my )?(?:\w+ )?pdfs?|split (?:\w+ ){0,3}into (?:separate|individual|single) (?:files|pages|pdfs)|rotate|reorder|rearrange|unlock|locked|encrypt|decrypt|password|(?:add|insert|put) (?:\w+ ){0,2}page numbers?|number the pages|bates|e ?sign|sign (?:the |a |my |this )?(?:pdf|document|contract|agreement|form)|(?:add|insert|put) (?:\w+ ){0,3}signature|(?:delete|remove|insert|extract) (?:\w+ ){0,2}pages?|watermark)\b/.test(q) &&
      !/\b(?:redact|black out|hide|mask|cover|blur|listen\w*|hear|aloud|audio|narrat\w*|wav|mp3|commute)\b/.test(q),
  },
  {
    id: "photo-edit",
    message: "ToolDrawer can't resize, crop, filter or retouch photos.",
    instead: [],
    test: (q) =>
      /\b(?:resiz\w*|crop|rotate|flip|colori[sz]e|red ?eye|filters?|luts?|presets?|colou?r grad\w*|vintage (?:filter|look|effect|preset)|watermark\w*|collage|face ?swap|swap (?:\w+ )?faces|age filter|look (?:\d+ years )?(?:older|younger)|whiten|smooth (?:\w+ )?skin|skin retouch\w*|replace (?:\w+ ){0,3}sky|sky replac\w*|meme|text overlay|straighten (?:\w+ )?horizon|horizon)\b/.test(q) &&
      /\b(?:photos?|pictures?|pics?|images?|jpe?g|png|webp|selfies?|portraits?|landscape)\b/.test(q) &&
      !/\b(?:white ?board|board|product|listing|shop|store|marketplace|square|corners|upscal\w*|enlarge|bigger|larger|\d ?x|double|triple|times|pdfs?|figures?|charts?|exhibits|tables|graphs|transparent|background|cut ?out|isolate|sticker)\b/.test(q),
  },
  {
    id: "media-edit",
    message: "ToolDrawer can't add effects to video or audio, such as speed changes, transitions, music or stabilizing.",
    instead: [],
    test: (q) =>
      /\b(?:stabiliz\w*|shaky|slow ?mo\w*|slow motion|speed (?:it )?up|\d(?:\.\d)?x speed|playback speed|crossfade|transitions?|(?:every|each|all|individual) frames?|frames? (?:from|of)|green ?screen|chroma ?key|colou?r grad\w*|(?:add|put) (?:\w+ ){0,3}(?:background )?music|(?:merge|join|stitch|combine) (?:\w+ ){0,3}(?:videos?|clips|mp4s?)|dub\w*|lip ?sync|reverse (?:the |a )?(?:video|clip)|loudness|lufs|normali[sz]e (?:\w+ ){0,2}(?:volume|loudness|audio))\b/.test(q) &&
      /\b(?:videos?|clips?|mp4|mov|footage|film|movie|recordings?|podcast|audio|lecture|episode|track|songs?|reel)\b/.test(q) ||
      /\b(?:videos?|screen recordings?|clips?|mp4|mov|footage) (?:\w+ ){0,6}(?:in)?to (?:an? )?(?:animated |looping )?gifs?\b/.test(q) && !/\b(?:dumpling|selfie|face)\b/.test(q),
  },
  {
    id: "make-audio",
    message: "ToolDrawer can't make music, clone or change voices, separate vocals or name a song.",
    instead: [],
    test: (q) =>
      /\b(?:(?:compose|generate|create|make|write) (?:\w+ ){0,4}(?:music|song|beat|jingle|soundtrack|melody|sound effects?|sfx|whoosh)|royalty ?free|clone (?:\w+ )?voice|voice clon\w*|voice changer|change (?:\w+ )?(?:voice|pitch)|pitch (?:up|down|shift\w*)|semitones?|deeper voice|sound deeper|(?:remove|isolate|separate|extract) (?:the )?vocals|vocal remov\w*|karaoke (?:track|version)|instrumental|(?:identify|name|recogni[sz]e) (?:the |this |a )?song|what song)\b/.test(q),
  },
  {
    id: "make-image",
    message: "ToolDrawer can't generate images, logos or art.",
    instead: [],
    test: (q) =>
      /\b(?:generate (?:\w+ ){0,3}(?:image|picture|photo|art|artwork|logo|illustration|icon)|ai (?:art|image|picture)|art generator|image generator|text to image|(?:make|create|design|draw) (?:me )?(?:an? )?(?:new )?(?:logo|icon|favicon|illustration|painting)|realistic (?:render\w*|image)|rendered image|vectori[sz]\w*|(?:in)?to (?:an? )?svg|favicon)\b/.test(q) &&
      !/\b(?:colou?ring|line ?art|trac(?:e|ing)|outlines?|stencil|activity (?:page|sheet))\b/.test(q),
  },
  {
    id: "writing",
    message: "ToolDrawer can't write, summarize or proofread text.",
    instead: [],
    test: (q) =>
      /\b(?:summari[sz]\w*|(?:write|give|make|create) (?:me )?an? (?:\w+ )?summary|bullet points|action items|tl ?dr|proofread\w*|grammar|spell ?check\w*|spelling (?:mistakes|errors)|paraphrase|rewrite|write (?:a|an|me|my) (?:\w+ ){0,3}(?:letter|email|essay|post|poem|story|bio|caption for|reply)|draft (?:a|an) (?:email|letter|reply|post))\b/.test(q) &&
      !/\b(?:themes?|counts?|survey|feedback|reviews|responses|aloud|out loud|by ear|listen|hear|read (?:it|this|my) (?:\w+ )?(?:to me|back)|so (?:i|we|they) can (?:\w+ ){0,2}summari[sz]e|restore)\b/.test(q),
  },
  {
    id: "code",
    message: "ToolDrawer can't write or fix code.",
    instead: [],
    test: (q) =>
      /\b(?:python|javascript|typescript|java|sql|regex|regular expression|git|merge conflict|deploy (?:a |an |my |the )?(?:\w+ )?(?:app|site|server|service|code|website)|docker|kubernetes|vps|api|typeerror|nonetype|exception|stack trace|compile|unit tests?|src|node app|app ts|app js)\b/.test(q) &&
      !/\b(?:screenshots?|screen grabs?|screen captures?|bug report|support ticket)\b/.test(q),
  },
];
