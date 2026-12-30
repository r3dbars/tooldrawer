// Reads a video's pictures from the file. The local command's browser page has its own copy of this
// file, built by scripts/build-video-cli.mjs, because the worker file does without a video reader.
import { BlobSource, EncodedPacketSink, Input, MATROSKA, MP4, QTFF, VideoSampleSink, WEBM } from "mediabunny";
import { HELD } from "./scan.js";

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

/** When the file's first track starts and its last one ends, or null when it cannot be read. */
export async function fileSpan(file) {
  const input = new Input({ source: new BlobSource(file), formats: FORMATS });
  try {
    const tracks = (await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()])).filter(Boolean);
    const from = Math.max(0, await input.getFirstTimestamp(tracks));
    return { from, to: from && await input.computeDuration(tracks) };
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

/**
 * The picture that is on screen at a time, to be closed, and since when. `start` is the player's time for
 * the video's own zero, and is counted in the answer. Null when the file cannot be read.
 */
export async function pictureAt(file, sec, start = 0) {
  return readPictures(file, async (sink, origin) => {
    const sample = await sink.getSample(origin + sec + 0.001);
    if (!sample) return null;
    return { sample, from: start + sample.timestamp - origin };
  }).catch(() => null);
}

const listings = new WeakMap();

/**
 * Since when the picture at a time has been on screen, for a video that somewhere keeps one picture up
 * for long, also when only its sound goes on at the end. `start` is the player's time for the video's
 * own zero, and is counted in the answer. Null for ordinary video and for files that cannot be read.
 * Only the file's list of pictures is read.
 */
export async function pictureSince(file, sec, start = 0) {
  if (!listings.has(file)) listings.set(file, listPictures(file).catch(() => null));
  const list = await listings.get(file);
  const packet = await list?.sink.getPacket(list.origin + sec + 0.001, { metadataOnly: true });
  return packet ? start + packet.timestamp - list.origin : null;
}

async function listPictures(file) {
  // Safari's engine shows the right pictures of a WebM.
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF] });
  const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
  const tracks = audio ? [video, audio] : [video], sink = new EncodedPacketSink(video);
  const times = [await input.computeDuration(tracks)];
  for await (const { timestamp } of sink.packets(undefined, undefined, { metadataOnly: true })) times.push(timestamp);
  times.sort((a, b) => a - b);
  if (!times.some((t, i) => t - times[i - 1] > HELD)) return null;
  return { sink, origin: Math.max(0, await input.getFirstTimestamp(tracks)) };
}
