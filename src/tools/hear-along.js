// On a computer, hear a long recording while the person is still speaking, so
// little is left to do after Stop. Only chunks that nothing said later can
// change are heard, and the job keeps them only if the finished recording has
// the same samples there. Decode less often as the recording grows.
// `mine` holds what was heard so far. Loaded when a recording starts. The panel hands over its
// own helpers, because a file shared by both would cost its page an extra request.
export async function hearAlong(mine, { recording, parts, engine, decode, cutsIn, same, seconds, active, running }) {
  for (let due = 30; ;) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    // The type is only known once the recorder runs. WebM can be decoded as it grows.
    if (!active() || !/webm/.test(recording.mimeType)) return;
    const length = seconds();
    if (length < due || !engine.ready) continue;
    due = Math.max(length + 25, length * 1.1);
    const written = new Promise(resolve => recording.addEventListener("dataavailable", resolve, { once: true }));
    recording.requestData();
    await written;
    const opening = await decode(await new Blob(parts).arrayBuffer());
    const cuts = await cutsIn(opening);
    const agrees = mine.cuts.every((cut, i) => cut === cuts[i]) && await same(mine.pcm, opening, mine.cuts.at(-1));
    if (!agrees || !active()) return;
    mine.pcm = opening;
    for (let i = mine.cuts.length - 1; i < cuts.length - 1 && active(); i++) {
      mine.cuts.push(cuts[i + 1]);
      // A chunk with no words is left for the job, which tries it a second way.
      const work = engine.run(opening.slice(cuts[i], cuts[i + 1])).then(({ text }) => {
        mine.texts[i] = text.trim() || undefined;
      }, () => {});
      running(work);
      await work;
    }
  }
}
