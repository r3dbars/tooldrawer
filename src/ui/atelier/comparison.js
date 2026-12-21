// A single two-channel buffer keeps both versions on one sample clock.
// No new seek, decode, or playback start is needed when the listener switches.
export function makeComparison(pair, notify) {
  let ctx, ready, splitter, gains, playingNode, startedAt;
  let position = 0,
    playing = false,
    revision = 0,
    selection = 1;
  const time = () =>
    playingNode ? Math.min(pair.duration, position + Math.max(0, ctx.currentTime - startedAt)) : position;
  function mix() {
    if (!gains) return;
    const t = ctx.currentTime;
    gains.forEach((gain, i) => {
      const next = Number(i === selection) * (i ? 1 : pair.gain);
      gain.cancelScheduledValues(t);
      gain.setValueAtTime(gain.value, t);
      if (playingNode) gain.linearRampToValueAtTime(next, t + 0.016);
      else gain.setValueAtTime(next, t);
    });
  }
  async function prepare() {
    const clips = await Promise.all(
      pair.clips.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw Error("Sample unavailable");
        return ctx.decodeAudioData(await response.arrayBuffer());
      }),
    );
    const rate = ctx.sampleRate;
    const stereo = ctx.createBuffer(2, Math.round(rate * pair.duration), rate);
    clips.forEach((clip, i) => {
      const start = i ? Math.round(pair.offset * rate) : 0;
      stereo.copyToChannel(clip.getChannelData(0).subarray(start), i);
    });
    splitter = ctx.createChannelSplitter(2);
    gains = clips.map((_, i) => {
      const channel = ctx.createGain();
      splitter.connect(channel, i);
      channel.connect(ctx.destination);
      return channel.gain;
    });
    mix();
    return stereo;
  }
  function stop() {
    if (!playingNode) return;
    position = time();
    playingNode.onended = null;
    playingNode.stop();
    playingNode.disconnect();
    playingNode = null;
  }
  function start(buffer) {
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(splitter);
    node.onended = () => {
      if (playingNode !== node) return;
      node.disconnect();
      playingNode = null;
      playing = false;
      position = pair.duration;
      notify();
    };
    startedAt = ctx.currentTime;
    node.start(startedAt, position);
    playingNode = node;
  }
  const player = {
    duration: pair.duration,
    get currentTime() {
      return time();
    },
    set currentTime(t) {
      const resume = !!playingNode,
        data = playingNode?.buffer;
      stop();
      position = Math.max(0, Math.min(pair.duration, t));
      if (position >= pair.duration) this.pause();
      else if (resume) start(data);
    },
    get paused() {
      return !playing;
    },
    select(id) {
      selection = Number(id === "cleaned");
      mix();
    },
    pause() {
      revision++;
      stop();
      playing = false;
      notify();
    },
    async play() {
      if (playing) return;
      const intent = ++revision;
      if (position >= pair.duration) position = 0;
      playing = true;
      notify();
      try {
        ctx ??= new (window.AudioContext || window.webkitAudioContext)();
        const running = ctx.resume();
        ready ??= prepare();
        const [buffer] = await Promise.all([ready, running]);
        if (intent === revision) start(buffer);
      } catch (error) {
        if (intent !== revision) return;
        playing = false;
        ready = null;
        throw error;
      }
    },
  };
  return player;
}
