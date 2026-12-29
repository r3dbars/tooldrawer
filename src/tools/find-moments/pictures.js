// Reads a video's pictures from the file. The local command's browser page has its own copy of this
// file, built by scripts/build-video-cli.mjs, because the worker file does without a video reader.
import { BlobSource, Input, MATROSKA, MP4, QTFF, VideoSampleSink, WEBM } from "mediabunny";

export const FORMATS = [MP4, QTFF, MATROSKA, WEBM];

/** Calls `work(sink, origin)`, where `origin` is the file's time for the player's zero. */
export async function readPictures(file, work) {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video || !await video.canDecode()) return null;
    const origin = Math.max(0, await input.getFirstTimestamp(audio ? [video, audio] : [video]));
    return await work(new VideoSampleSink(video), origin);
  } finally {
    input.dispose();
  }
}

/** The picture that is on screen at a time, to be closed, and since when. Null when the file cannot be read. */
export async function pictureAt(file, sec) {
  return readPictures(file, async (sink, origin) => {
    const sample = await sink.getSample(origin + sec + 0.001);
    if (!sample) return null;
    return { sample, from: sample.timestamp - origin };
  }).catch(() => null);
}
