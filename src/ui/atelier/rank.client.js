const aliases = {
  youtube: "transcribe youtube link url subtitles captions transcript video",
  voice:
    "tts text to speech text to audio read it aloud read aloud read out loud speak narration narrate voiceover voice over generate voice read directions half speed",
  transcribe:
    "stt speech to text audio to text video to text recording to text voice to text transcript transcription captions subtitles meeting recording notes extract spoken words mp4",
  cutout:
    "remove background remove bg erase background transparent png cut out isolate subject photo image picture",
  "clean-audio":
    "remove background noise remove noise reduce noise reduction denoise hiss hum echo clean up audio enhance voice recording sound",
  upscale:
    "enlarge sharpen enhance image photo picture higher resolution improve quality bigger clearer unblur 2x 4x",
};

const normalize = (value) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function rank(tools, query) {
  const q = normalize(query)
    .replace(" into ", " to ")
    .replace(/^(turn|convert) /, "");
  if (!q) return tools.slice();
  const words = q
    .split(" ")
    .filter(
      (w) => !/^(a|an|the|my|this|to|into|from|of|for|make|turn|convert|please|i|want|me|can|you)$/.test(w),
    );
  return tools
    .map((tool) => {
      const title = normalize(tool.name);
      const tags = normalize([tool.id, ...tool.tags, aliases[tool.id]].join(" "));
      const info = normalize([tool.tagline, tool.category].join(" "));
      let score =
        title === q
          ? 100
          : title.startsWith(q)
            ? 90
            : title.includes(q)
              ? 80
              : tags.includes(q)
                ? 70
                : info.includes(q)
                  ? 60
                  : 0;
      if (!score && words.length) {
        const hits = words.map((w) =>
          title.includes(w) ? 5 : tags.includes(w) ? 3 : info.includes(w) ? 1 : 0,
        );
        if (hits.every(Boolean)) score = hits.reduce((a, b) => a + b) / words.length;
      }
      return { tool, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.tool);
}
