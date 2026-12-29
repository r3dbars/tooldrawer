// Put our own copy of the video and sound tools' model files on models.tooldrawer.app.
//
//   node scripts/upload-copies.mjs                     show what would be uploaded. Changes nothing online
//   node scripts/upload-copies.mjs --from <folder>     use files you already have, found by size and hash
//   node scripts/upload-copies.mjs --upload            upload. REQUIRES OWNER APPROVAL
//
// It never replaces or deletes: every write carries "If-None-Match: *", so the storage itself refuses
// a key that exists. After each upload it downloads the public copy and checks its SHA-256. Only then
// does it add the file to src/tools/our-copies.json, which is what makes the website use the copy.
// Run it again after a failure. It skips what is already there and checks it.
//
// Files it cannot find are downloaded from their pinned publisher into dist/our-copies, up to 700 MB.
// --upload needs an R2 token for this one bucket ("Object Read & Write") in three variables:
// R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.
import { createHash, createHmac } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { MIRROR_PREFIX, originUrlOf } from "../src/tools/delivery-policy.js";
import { isMain, readArgs } from "./args.mjs";
import { hashStream } from "./add-model.mjs";
import { qaRunHeaders } from "./loop/qa-run.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const LIST = join(ROOT, "src/tools/our-copies.json");
const STORE = join(ROOT, "dist/our-copies");
export const PIN_FILES = ["edit-video/origins.json", "edit-video/clarity-origin.json", "reframe-video/origins.json",
  "find-moments/origins.json", "identify-speakers/origins.json", "remove-music/origins.json"];
const NOTICES = ["edit-video", "clarity", "reframe-video", "find-moments", "identify-speakers", "remove-music", "nvidia-open-model-license"];
const IMMUTABLE = "public, max-age=31536000, immutable";
const ALLOWED = "/v1/";

// Models we do not copy, and why. They keep coming from their publisher.
export const NOT_COPIED = {
  "lr-asd-talkset": "The weights carry no licence statement of their own, and their training data has non-commercial terms.",
};

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const MB = bytes => (bytes / 1e6).toFixed(1) + " MB";

// Each file once, though two tools pin the same speech detector.
export async function pinnedFiles(read = name => readFile(join(ROOT, "src/tools", name), "utf8")) {
  const files = new Map(), skipped = [];
  for (const name of PIN_FILES) for (const [key, entry] of Object.entries(JSON.parse(await read(name)))) {
    for (const [file, pin] of Object.entries(entry.files)) {
      const tool = name.split("/")[0];
      if (Object.hasOwn(NOT_COPIED, key)) { skipped.push({ key, file, tool, pin, why: NOT_COPIED[key] }); continue; }
      const seen = files.get(pin.sha256);
      if (seen) seen.tools.push(tool);
      else files.set(pin.sha256, { key, file, pin, tools: [tool], url: originUrlOf(key, entry, file) });
    }
  }
  return { files: [...files.values()], skipped };
}

export const objectsOf = ({ pin }) => [
  { key: `v1/${pin.sha256}.bin`, bytes: pin.bytes, headers: { "content-type": "application/octet-stream", "cache-control": IMMUTABLE } },
  ...pin.gzip ? [{ key: `v1/${pin.sha256}.bin.gz`, bytes: pin.gzip, gzip: true, headers: {
    "content-type": "application/octet-stream", "content-encoding": "gzip", "cache-control": IMMUTABLE + ", no-transform" } }] : [],
];

// The licences ask for their text and credits to travel with the files.
export async function noticeObject() {
  const parts = await Promise.all(NOTICES.map(name => readFile(join(ROOT, "public/licenses", name + ".txt"), "utf8")));
  const body = Buffer.from("Notice\n\nLicences and credits for the model files kept here. The files are unchanged copies.\n" +
    "The Apache License 2.0 text is in the Reframe Video part.\n\n" + parts.join("\n\n" + "=".repeat(78) + "\n\n"));
  return { key: `v1/${sha(body)}.txt`, bytes: body.length, body, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": IMMUTABLE } };
}

// AWS Signature Version 4, which R2 uses. Exported for the published test vector.
export function sign({ method, url, headers = {}, bodyHash, id, secret, region = "auto", now = new Date() }) {
  const { host, pathname, searchParams } = new URL(url);
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, ""), day = stamp.slice(0, 8);
  const all = { ...headers, host, "x-amz-content-sha256": bodyHash, "x-amz-date": stamp };
  const names = Object.keys(all).sort(), signed = names.join(";");
  const query = [...searchParams].map(p => p.map(encodeURIComponent).join("=")).sort().join("&");
  const request = [method, pathname, query, ...names.map(n => n + ":" + String(all[n]).trim()), "", signed, bodyHash].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
  const key = [region, "s3", "aws4_request"].reduce(hmac, hmac("AWS4" + secret, day));
  const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha(request)].join("\n")).digest("hex");
  const { host: _, ...sent } = all;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${id}/${scope},SignedHeaders=${signed},Signature=${signature}` };
}

// The only write in this file. "exists" means the storage refused because the key is taken.
export async function putNew({ endpoint, id, secret, fetch: send = fetch }, object, body) {
  if (!("/" + object.key).startsWith(ALLOWED)) throw Error("Refusing a key outside v1/");
  const url = endpoint + "/" + object.key;
  const headers = { ...object.headers, "if-none-match": "*", "content-md5": createHash("md5").update(body).digest("base64") };
  const response = await send(url, { method: "PUT", body, headers: sign({ method: "PUT", url, headers, bodyHash: sha(body), id, secret }) });
  await response.arrayBuffer();
  if (response.status === 412) return "exists";
  if (!response.ok) throw Error(`The storage refused ${object.key}: HTTP ${response.status}`);
  return "uploaded";
}

// A question in the address keeps a "not there yet" answer out of the cache that visitors read.
const publicUrl = (base, key) => `${base}${key.slice(3)}?check=${Date.now()}`;
const asBrowser = () => ({ ...qaRunHeaders(), origin: "https://tooldrawer.app", "accept-encoding": "gzip" });

export async function isThere(object, { base = MIRROR_PREFIX, fetch: get = fetch } = {}) {
  const response = await get(publicUrl(base, object.key), { method: "HEAD", headers: asBrowser(), signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) return false;
  if (!response.ok) throw Error(`Could not look up ${object.key}: HTTP ${response.status}`);
  return true;
}

// Downloads the public copy the way a browser would and compares it with the pin.
export async function checkPublic(object, wanted, { base = MIRROR_PREFIX, fetch: get = fetch } = {}) {
  const response = await get(publicUrl(base, object.key), { headers: asBrowser(), signal: AbortSignal.timeout(900_000) });
  const problem = text => Error(`${object.key} ${text}. It was not added to the list`);
  if (!response.ok) throw problem("answers HTTP " + response.status);
  for (const [name, value] of Object.entries({ ...object.headers, "access-control-allow-origin": "*" })) {
    if (response.headers.get(name) !== value) throw problem(`has the wrong ${name}`);
  }
  const { bytes, sha256 } = await hashStream(response.body);
  if (bytes !== wanted.bytes || sha256 !== wanted.sha256) throw problem("does not match its SHA-256");
}

async function localCopies(folders) {
  const bySize = new Map();
  for (const folder of folders) for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name), { size } = await stat(path);
    bySize.set(size, [...bySize.get(size) ?? [], path]);
  }
  return bySize;
}

// The file's bytes, checked against the pin and every 4 MiB part.
async function bytesOf({ file, pin, url }, bySize, log) {
  const good = async bytes => {
    const got = await hashStream([bytes]);
    return got.sha256 === pin.sha256 && got.bytes === pin.bytes && got.parts.join() === pin.parts.join();
  };
  for (const path of bySize.get(pin.bytes) ?? []) {
    const bytes = await readFile(path);
    if (await good(bytes)) return bytes;
  }
  log("  downloading " + file);
  const response = await fetch(url, { signal: AbortSignal.timeout(1_800_000) });
  if (!response.ok) throw Error(`Could not download ${file}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!await good(bytes)) throw Error(file + " does not match its pin");
  await mkdir(STORE, { recursive: true });
  const target = join(STORE, pin.sha256 + ".bin"), temp = `${target}.${process.pid}`;
  await writeFile(temp, bytes);
  await rename(temp, target);
  return bytes;
}

async function addToList(path, sha256) {
  const { files } = JSON.parse(await readFile(path, "utf8"));
  const temp = `${path}.${process.pid}`;
  await writeFile(temp, JSON.stringify({ files: [...new Set([...files, sha256])].sort() }, null, 2) + "\n");
  await rename(temp, path);
}

export async function run({ upload = false, from = [], env = process.env, base = MIRROR_PREFIX, endpoint, list = LIST, pins, log = console.log } = {}) {
  const { files, skipped } = pins ?? await pinnedFiles(), notice = await noticeObject();
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: id, R2_SECRET_ACCESS_KEY: secret } = env;
  if (upload && !(account && id && secret)) throw Error("--upload needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Nothing was uploaded");
  const store = { endpoint: endpoint ?? `https://${account}.r2.cloudflarestorage.com/tooldrawer-models`, id, secret };
  const bySize = await localCopies([STORE, join(ROOT, "dist/qa-models"), ...from]);
  const total = { objects: 0, bytes: 0, there: 0 };
  const count = (object, there) => { total.objects++; total.bytes += object.bytes; if (there) total.there++; };

  // All at once: fifty small questions. The uploads below go one at a time.
  const found = new Map(await Promise.all([notice, ...files.flatMap(objectsOf)].map(async object => [object.key, await isThere(object, { base })])));
  const noticeThere = found.get(notice.key);
  count(notice, noticeThere);
  log(`${noticeThere ? "there" : "new  "}  ${MB(notice.bytes).padStart(9)}  licences and credits  ${notice.key}`);
  if (upload) {
    if (!noticeThere) await putNew(store, notice, notice.body);
    await checkPublic(notice, { bytes: notice.bytes, sha256: sha(notice.body) }, { base });
  }
  for (const item of files) {
    const bytes = await bytesOf(item, bySize, log);
    for (const object of objectsOf(item)) {
      const there = found.get(object.key);
      count(object, there);
      log(`${there ? "there" : "new  "}  ${MB(object.bytes).padStart(9)}  ${item.tools.join(" + ")}: ${item.key}/${item.file}${object.gzip ? " (compressed)" : ""}  ${object.key}`);
      if (!there || upload) {
        const body = object.gzip ? await promisify(gzip)(bytes, { level: 9 }) : bytes;
        if (body.length !== object.bytes) throw Error(`${item.file} compresses to ${body.length} bytes here, but its pin says ${object.bytes}. Use the Node version in package.json`);
        if (upload && !there) await putNew(store, object, body);
      }
      if (upload) await checkPublic(object, item.pin, { base });
    }
    if (upload) { await addToList(list, item.pin.sha256); log("  checked and listed"); }
  }
  for (const { tool, key, why } of skipped) log(`skip   ${tool}: ${key}. ${why}`);
  log(`\n${total.objects} objects, ${MB(total.bytes)}. ${total.there} already there.`);
  log(upload ? "Every copy was read back and matches. Commit src/tools/our-copies.json, then run npm run check." : "Dry run. Nothing was uploaded and no list was changed.");
  return total;
}

if (isMain(import.meta)) {
  const { upload = false, from = [] } = readArgs(null, import.meta, { upload: { type: "boolean" }, from: { type: "string", multiple: true } });
  await run({ upload, from }).catch(error => { console.error("Stopped: " + error.message); process.exitCode = 1; });
}
