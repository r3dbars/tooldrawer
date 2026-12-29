// Read-only public metadata harvesters for Hugging Face, GitHub and papers (HF Daily Papers + arXiv).
// Never downloads model weights, executes remote code, deserializes pickle or writes to external services.

// Generic on purpose: outside services never need to know which project is looking.
const USER_AGENT = "model-metadata-reader/1.0";
const DEFAULT_TIMEOUT_MS = 18000;
const REPOSITORY = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;

export const QUERY_PACKS = {
  all: {
    hf: [
      { label: "hf-onnx-document-ocr", params: { filter: "onnx", search: "layout", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-onnx-depth-restore", params: { filter: "onnx", search: "depth", sort: "lastModified", direction: "-1", limit: "10" } },
      { label: "hf-onnx-audio-utility", params: { filter: "onnx", search: "vad", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-obscure-vision", params: { filter: "onnx", search: "deblur", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-obscure-audio", params: { filter: "onnx", search: "dereverb", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-table-formula", params: { filter: "onnx", search: "formula", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-watermark-inpaint", params: { filter: "onnx", search: "inpaint", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-lowlight-color", params: { filter: "onnx", search: "coloriz", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-sound-event", params: { filter: "onnx", search: "audioset", sort: "downloads", direction: "-1", limit: "10" } },
      { label: "hf-onnx-midi-pitch", params: { filter: "onnx", search: "midi", sort: "downloads", direction: "-1", limit: "10" } },
    ],
    github: [
      {
        label: "gh-onnx-vision-restore",
        q: 'onnx (deblur OR dewarp OR inpainting OR colorization) stars:20..4000 archived:false',
      },
      {
        label: "gh-onnx-doc-extract",
        q: 'onnx ("document layout" OR "formula recognition" OR "table recognition" OR deskew) stars:20..4000 archived:false',
      },
      {
        label: "gh-onnx-audio-niche",
        q: 'onnx (dereverb OR "audio tagging" OR "pitch detection" OR "sound event") stars:20..4000 archived:false',
      },
    ],
    arxiv: [
      {
        label: "arxiv-compact-vision-doc",
        query: '(cat:cs.CV OR cat:eess.IV) AND (ti:lightweight OR ti:compact OR ti:efficient OR ti:fast OR ti:tiny OR ti:mobile) AND (abs:deblur OR abs:dewarp OR abs:"shadow removal" OR abs:"low-light" OR abs:"document layout" OR abs:"glare removal" OR abs:"reflection removal" OR abs:inpainting OR abs:colorization)',
      },
      {
        label: "arxiv-compact-audio",
        query: '(cat:cs.SD OR cat:eess.AS) AND (ti:lightweight OR ti:compact OR ti:efficient OR ti:real-time OR ti:low-latency OR ti:tiny) AND (abs:dereverberation OR abs:"sound event" OR abs:"audio tagging" OR abs:"pitch estimation" OR abs:"music transcription" OR abs:"bandwidth extension" OR abs:"voice activity")',
      },
    ],
  },
  audio: {
    hf: [
      { label: "hf-audio-dereverb", params: { filter: "onnx", search: "dereverb", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-audio-event", params: { filter: "onnx", search: "audioset", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-audio-midi", params: { filter: "onnx", search: "midi", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-audio-vad", params: { filter: "onnx", search: "vad", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-audio-spoof", params: { filter: "onnx", search: "spoof", sort: "downloads", direction: "-1", limit: "12" } },
    ],
    github: [
      {
        label: "gh-audio-onnx",
        q: 'onnx (dereverb OR "sound event" OR "audio tagging" OR "pitch detection") stars:15..4000 archived:false',
      },
    ],
    arxiv: [
      {
        label: "arxiv-audio-compact",
        query: '(cat:cs.SD OR cat:eess.AS) AND (ti:lightweight OR ti:efficient OR ti:real-time OR ti:compact OR ti:tiny) AND (abs:dereverberation OR abs:"sound event" OR abs:"pitch" OR abs:"chord" OR abs:"bandwidth extension" OR abs:"audio restoration")',
      },
    ],
  },
  vision: {
    hf: [
      { label: "hf-vision-deblur", params: { filter: "onnx", search: "deblur", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-vision-inpaint", params: { filter: "onnx", search: "inpaint", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-vision-depth", params: { filter: "onnx", search: "depth", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-vision-color", params: { filter: "onnx", search: "coloriz", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-vision-lowlight", params: { filter: "onnx", search: "low-light", sort: "downloads", direction: "-1", limit: "12" } },
    ],
    github: [
      {
        label: "gh-vision-onnx",
        q: 'onnx (deblur OR inpainting OR "low-light" OR colorization) stars:15..4000 archived:false',
      },
    ],
    arxiv: [
      {
        label: "arxiv-vision-compact",
        query: '(cat:cs.CV OR cat:eess.IV) AND (ti:lightweight OR ti:compact OR ti:efficient OR ti:fast OR ti:tiny) AND (abs:deblur OR abs:"low-light" OR abs:"shadow removal" OR abs:"reflection removal" OR abs:inpainting OR abs:colorization OR abs:dehazing)',
      },
    ],
  },
  document: {
    hf: [
      { label: "hf-doc-layout", params: { filter: "onnx", search: "layout", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-doc-table", params: { filter: "onnx", search: "table", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-doc-formula", params: { filter: "onnx", search: "formula", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-doc-dewarp", params: { filter: "onnx", search: "dewarp", sort: "downloads", direction: "-1", limit: "12" } },
      { label: "hf-doc-barcode", params: { filter: "onnx", search: "barcode", sort: "downloads", direction: "-1", limit: "12" } },
    ],
    github: [
      {
        label: "gh-doc-onnx",
        q: 'onnx ("document layout" OR dewarp OR "table recognition" OR "formula recognition") stars:15..4000 archived:false',
      },
    ],
    arxiv: [
      {
        label: "arxiv-doc-compact",
        query: '(cat:cs.CV OR cat:cs.CL) AND (ti:lightweight OR ti:compact OR ti:efficient OR ti:fast OR ti:tiny) AND (abs:"document layout" OR abs:dewarp OR abs:"table recognition" OR abs:"formula recognition" OR abs:"document enhancement" OR abs:"sheet music")',
      },
    ],
  },
};

QUERY_PACKS.daily = {
  hf: ["low-light", "moire", "dereverb", "line-detection", "coloriz", "dehaze", "edge-detection", "deblur", "beat", "vad"]
    .map(search => ({ label: "hf-recent-" + search, params: { filter: "onnx", search, sort: "lastModified", direction: "-1", limit: "16" } })),
  github: [
    { label: "gh-recent-photo", q: '"low light" onnx stars:1..4000 archived:false' },
    { label: "gh-recent-geometry", q: '"line detection" onnx stars:1..4000 archived:false' },
    { label: "gh-recent-speech", q: '"voice activity" onnx stars:1..4000 archived:false' },
  ],
  arxiv: QUERY_PACKS.all.arxiv,
};

function failure(error) {
  return error?.status ? "HTTP " + error.status : error?.name === "TimeoutError" ? "timeout" : "metadata unavailable";
}

async function inGroups(items, read) {
  const results = [];
  for (let i = 0; i < items.length; i += 3) {
    results.push(...await Promise.allSettled(items.slice(i, i + 3).map(read)));
  }
  return results;
}

function diversify(items, group) {
  const groups = Map.groupBy(items, group);
  const order = [];
  for (let i = 0; order.length < items.length; i++) {
    for (const group of groups.values()) if (group[i]) order.push(group[i]);
  }
  return order;
}

function freshFirst(items, isRepeat, order) {
  const groups = Map.groupBy(items, isRepeat);
  return [...order(groups.get(false) ?? []), ...order(groups.get(true) ?? [])];
}

function ghHeaders() {
  // Even if a local client is authenticated, search only the public catalog.
  return { Accept: "application/vnd.github+json" };
}

async function fetchJson(url, { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rateRemaining = response.headers?.get?.("x-ratelimit-remaining");
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status} for ${url}`);
    err.status = response.status;
    err.rateRemaining = rateRemaining;
    throw err;
  }
  return { data: await response.json(), status: response.status, rateRemaining };
}

async function fetchText(url, { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw Object.assign(new Error("Metadata request failed"), { status: response.status });
  return response.text();
}

export function extractLinksFromText(text) {
  const raw = String(text ?? "");
  const githubRepos = new Set();
  const hfModels = new Set();
  const arxivIds = new Set();

  for (const m of raw.matchAll(/https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)(?=[/\s),.;"'>]|$)/gi)) {
    const slug = m[1].replace(/\.git$/i, "").replace(/[.,;)]+$/, "");
    if (!/^(topics|orgs|users|search|marketplace|features|about|sponsors)\//i.test(slug)) githubRepos.add(slug);
  }
  for (const m of raw.matchAll(/https?:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)(?=[/\s),.;"'>]|$)/gi)) {
    const slug = m[1].replace(/[.,;)]+$/, "");
    if (!/^(datasets|spaces|papers|docs|blog|api|models|collections|organizations)\//i.test(slug)) hfModels.add(slug);
  }
  for (const m of raw.matchAll(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:)(\d{4}\.\d{4,5})(?:v\d+)?/gi)) {
    arxivIds.add(m[1]);
  }
  return {
    githubRepos: [...githubRepos],
    hfModels: [...hfModels],
    arxivIds: [...arxivIds],
  };
}

export function parseArxivAtom(xml) {
  const entries = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  const tag = (body, name) => {
    const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(body);
    return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/\s+/g, " ").trim() : "";
  };
  for (const m of String(xml ?? "").matchAll(entryRe)) {
    const body = m[1];
    const rawId = tag(body, "id");
    const idMatch = /(\d{4}\.\d{4,5})(?:v\d+)?/.exec(rawId);
    const arxivId = idMatch ? idMatch[1] : null;
    const title = tag(body, "title");
    const summary = tag(body, "summary");
    const published = tag(body, "published");
    const categories = [...body.matchAll(/<category[^>]*term="([^"]+)"/g)].map(c => c[1]);
    if (!arxivId || !title) continue;
    const links = extractLinksFromText(summary);
    entries.push({
      arxivId,
      title,
      summary,
      published,
      categories,
      paperUrl: `https://arxiv.org/abs/${arxivId}`,
      githubRepo: links.githubRepos[0] ?? null,
      hfModel: links.hfModels[0] ?? null,
    });
  }
  return entries;
}

export async function inspectHfModel(modelId, { fetchImpl = fetch } = {}) {
  const clean = String(modelId ?? "").trim().replace(/^https?:\/\/huggingface\.co\//i, "").replace(/\/tree\/.*$/, "").replace(/\/+$/, "");
  if (!REPOSITORY.test(clean) || /^(datasets|spaces|papers|api|models)\//i.test(clean)) return null;
  const url = `https://huggingface.co/api/models/${clean}?blobs=true`;
  const { data } = await fetchJson(url, { fetchImpl });
  if (data?.id?.toLowerCase() !== clean.toLowerCase()) throw new Error("Model identity mismatch.");
  const siblings = (data.siblings ?? []).map(f => ({
    rfilename: f.rfilename,
    size: f.size != null && f.lfs?.size != null && f.size !== f.lfs.size ? null : f.size ?? f.lfs?.size ?? null,
    sha256: f.lfs?.sha256 ?? null,
  }));
  const tags = Array.isArray(data.tags) ? data.tags : [];
  const arxivTag = tags.find(t => /^arxiv:\d{4}\.\d{4,5}$/i.test(t));
  return {
    id: data.id ?? clean,
    sha: data.sha ?? null,
    private: data.private ?? null,
    gated: data.gated ?? null,
    disabled: Boolean(data.disabled),
    downloads: data.downloads ?? 0,
    likes: data.likes ?? 0,
    lastModified: data.lastModified ?? null,
    pipeline_tag: data.pipeline_tag ?? null,
    library_name: data.library_name ?? null,
    tags,
    license: data.license ?? null,
    cardData: data.cardData ?? null,
    config: data.config ? { auto_map: data.config.auto_map ?? null, model_type: data.config.model_type ?? null } : null,
    siblings,
    apiUrl: url,
    cardUrl: data.sha ? `https://huggingface.co/${data.id ?? clean}/tree/${data.sha}` : `https://huggingface.co/${data.id ?? clean}`,
    arxivId: arxivTag ? arxivTag.slice(6) : null,
  };
}

export async function inspectGitHubRepo(fullName, { fetchImpl = fetch, includeReleases = true, warnings = [] } = {}) {
  const clean = String(fullName ?? "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!REPOSITORY.test(clean)) return null;
  const { data: repo, rateRemaining } = await fetchJson(`https://api.github.com/repos/${clean}`, { headers: ghHeaders(), fetchImpl });
  if (repo.private || repo.full_name?.toLowerCase() !== clean.toLowerCase()) throw new Error("Public repository identity mismatch.");
  let releaseAssets = [];
  if (includeReleases && (rateRemaining == null || Number(rateRemaining) > 5)) {
    try {
      const { data: rel } = await fetchJson(`https://api.github.com/repos/${clean}/releases/latest`, { headers: ghHeaders(), fetchImpl });
      releaseAssets = (rel.assets ?? []).map(a => ({
        name: a.name,
        bytes: a.size ?? null,
        downloadUrl: a.browser_download_url ?? null,
      }));
    } catch (err) {
      if (err.status !== 404) warnings.push(`GitHub release ${clean} failed: ${failure(err)}`);
    }
  }
  const textLinks = extractLinksFromText(`${repo.description ?? ""} ${repo.homepage ?? ""}`);
  return {
    fullName: repo.full_name ?? clean,
    htmlUrl: repo.html_url ?? `https://github.com/${clean}`,
    description: repo.description ?? "",
    homepage: repo.homepage ?? null,
    stars: repo.stargazers_count ?? 0,
    forks: repo.forks_count ?? 0,
    openIssues: repo.open_issues_count ?? 0,
    language: repo.language ?? null,
    topics: Array.isArray(repo.topics) ? repo.topics : [],
    licenseSpdx: repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION" ? repo.license.spdx_id : null,
    licenseName: repo.license?.name ?? null,
    archived: Boolean(repo.archived),
    pushedAt: repo.pushed_at ?? null,
    defaultBranch: repo.default_branch ?? null,
    repoSizeKb: repo.size ?? null,
    releaseAssets,
    linkedHfModels: textLinks.hfModels,
    linkedArxivIds: textLinks.arxivIds,
  };
}

export async function harvestSources({
  focus = "all",
  customQuery = null,
  hfDetailLimit = 18,
  ghDetailLimit = 10,
  paperLimit = 16,
  fetchImpl = fetch,
  history = new Map(),
  excluded = new Set(),
  capturedAt = new Date().toISOString(),
} = {}) {
  if (!Object.hasOwn(QUERY_PACKS, focus)) throw Error("Unknown --focus.");
  const pack = QUERY_PACKS[focus];
  const warnings = [];
  const stats = { hfQueries: 0, hfHits: 0, hfInspected: 0, ghQueries: 0, ghHits: 0, ghInspected: 0, papersDaily: 0, papersArxiv: 0 };

  // Fetch independent Hub metadata requests in small groups, preserving query
  // order for repeatable ties. Keep rate-limited GitHub and arXiv reads serial.
  const searchesForFocus = customQuery
    ? [{ label: "hf-custom", params: { filter: "onnx", search: customQuery, sort: "downloads", direction: "-1", limit: "16" } },
       { label: "hf-custom-any", params: { search: customQuery, sort: "likes", direction: "-1", limit: "10" } }]
    : pack.hf;
  const hfQueries = history.size ? searchesForFocus.map(q => ({ ...q, params: { ...q.params, "expand[]": "sha" } })) : searchesForFocus;
  const hfSeen = new Map();
  const searches = await inGroups(hfQueries, q => fetchJson(`https://huggingface.co/api/models?${new URLSearchParams(q.params)}`, { fetchImpl }));
  stats.hfQueries = searches.length;
  for (const [i, response] of searches.entries()) {
    const { label } = hfQueries[i];
    if (response.status === "rejected" || !Array.isArray(response.value.data)) {
      warnings.push(`HF query ${label} failed: ${failure(response.reason)}`);
      continue;
    }
    for (const item of response.value.data) {
      if (!REPOSITORY.test(item?.id)) continue;
      const key = "hf:" + item.id.toLowerCase();
      const hit = hfSeen.get(key) ?? { id: item.id, key, sha: item.sha, queries: new Set() };
      hit.queries.add(label);
      hfSeen.set(key, hit);
    }
  }
  stats.hfHits = hfSeen.size;
  const eligible = [...hfSeen.values()].filter(hit => !excluded.has(hit.key));
  stats.hfExcluded = hfSeen.size - eligible.length;
  // Recheck old listings if there is capacity. Access and labels can change
  // independently of file revisions.
  const pickedHf = freshFirst(eligible, hit => {
    const previous = history.get(hit.key);
    return !!previous && (!hit.sha || hit.sha === previous.revision);
  }, rows => diversify(rows, item => item.queries.values().next().value)).slice(0, hfDetailLimit);
  const details = await inGroups(pickedHf, item => inspectHfModel(item.id, { fetchImpl }));
  const hfModels = [];
  for (const [i, result] of details.entries()) {
    const item = pickedHf[i];
    if (result.status === "rejected" || !result.value) {
      warnings.push(`HF inspect ${item.id} failed: ${failure(result.reason)}`);
      continue;
    }
    hfModels.push({ ...result.value, discoveredBy: [...item.queries] });
  }

  // 2. GitHub Search (polite with unauthenticated 10 req/min limit).
  const ghQueries = customQuery
    ? [{ label: "gh-custom", q: `onnx (${customQuery}) stars:10..5000 archived:false` }]
    : pack.github;
  const ghSeen = new Map();
  for (const q of ghQueries) {
    stats.ghQueries++;
    try {
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q.q)}&sort=updated&order=desc&per_page=10`;
      const { data, rateRemaining } = await fetchJson(url, { headers: ghHeaders(), fetchImpl });
      for (const repo of data.items ?? []) {
        if (repo?.private || !REPOSITORY.test(repo?.full_name)) continue;
        const key = "gh:" + repo.full_name.toLowerCase();
        if (excluded.has(key)) continue;
        if (ghSeen.has(key)) {
          ghSeen.get(key).discoveredBy.push(q.label);
          continue;
        }
        const links = extractLinksFromText(`${repo.description ?? ""} ${repo.homepage ?? ""}`);
        ghSeen.set(key, {
          fullName: repo.full_name,
          htmlUrl: repo.html_url,
          description: repo.description ?? "",
          homepage: repo.homepage ?? null,
          stars: repo.stargazers_count ?? 0,
          forks: repo.forks_count ?? 0,
          openIssues: repo.open_issues_count ?? 0,
          language: repo.language ?? null,
          topics: Array.isArray(repo.topics) ? repo.topics : [],
          licenseSpdx: repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION" ? repo.license.spdx_id : null,
          licenseName: repo.license?.name ?? null,
          archived: Boolean(repo.archived),
          pushedAt: repo.pushed_at ?? null,
          defaultBranch: repo.default_branch ?? null,
          repoSizeKb: repo.size ?? null,
          releaseAssets: [],
          linkedHfModels: links.hfModels,
          linkedArxivIds: links.arxivIds,
          discoveredBy: [q.label],
        });
      }
      if (rateRemaining != null && Number(rateRemaining) <= 1) {
        warnings.push("GitHub search rate limit nearly reached; stopping extra search queries.");
        break;
      }
    } catch (err) {
      warnings.push(`GitHub query ${q.label} failed: ${failure(err)}`);
      if (err.status === 429 || err.status === 403) break;
    }
  }
  stats.ghHits = ghSeen.size;

  const githubRepos = freshFirst([...ghSeen.values()], r => history.has("gh:" + r.fullName.toLowerCase()),
    rows => diversify(rows, r => r.discoveredBy[0])).slice(0, ghDetailLimit);
  for (const repo of githubRepos) {
    try {
      const { data: rel } = await fetchJson(`https://api.github.com/repos/${repo.fullName}/releases/latest`, { headers: ghHeaders(), fetchImpl });
      repo.releaseAssets = (rel.assets ?? []).map(a => ({
        name: a.name,
        bytes: a.size ?? null,
        downloadUrl: a.browser_download_url ?? null,
      }));
      stats.ghInspected++;
    } catch (err) {
      if (err.status === 404) stats.ghInspected++;
      if (err.status !== 404) warnings.push(`GitHub release ${repo.fullName} failed: ${failure(err)}`);
      if (err.status === 429 || err.status === 403) break;
    }
  }

  // 3. Papers: HF Daily Papers + arXiv API.
  const paperSeen = new Map();
  try {
    const { data } = await fetchJson(`https://huggingface.co/api/daily_papers?limit=${Math.min(40, paperLimit * 2)}`, { fetchImpl });
    for (const row of Array.isArray(data) ? data : []) {
      const p = row.paper ?? row;
      const arxivId = /^(\d{4}\.\d{4,5})(?:v\d+)?$/.exec(p.id)?.[1];
      if (!arxivId || paperSeen.has(arxivId)) continue;
      const summary = p.summary ?? row.summary ?? "";
      const textLinks = extractLinksFromText(`${summary} ${p.projectPage ?? ""} ${p.githubRepo ?? ""}`);
      const ghSlug = typeof p.githubRepo === "string" && p.githubRepo
        ? p.githubRepo.replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "")
        : (textLinks.githubRepos[0] ?? null);
      paperSeen.set(arxivId, {
        arxivId,
        title: p.title ?? row.title ?? "",
        summary,
        published: p.publishedAt ?? row.publishedAt ?? null,
        upvotes: p.upvotes ?? 0,
        paperUrl: `https://arxiv.org/abs/${arxivId}`,
        hfPaperUrl: `https://huggingface.co/papers/${arxivId}`,
        projectPage: p.projectPage ?? null,
        githubRepo: REPOSITORY.test(ghSlug) ? ghSlug : null,
        githubStars: p.githubStars ?? null,
        hfModel: textLinks.hfModels[0] ?? null,
        discoveredBy: ["hf-daily-papers"],
      });
      stats.papersDaily++;
    }
  } catch (err) {
    warnings.push(`HF Daily Papers failed: ${failure(err)}`);
  }

  const arxivQueries = customQuery
    ? [{ label: "arxiv-custom", query: `(cat:cs.CV OR cat:cs.SD OR cat:eess.AS OR cat:eess.IV) AND all:${customQuery}` }]
    : pack.arxiv;
  for (const q of arxivQueries) {
    try {
      const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q.query)}&sortBy=submittedDate&sortOrder=descending&max_results=${Math.ceil(paperLimit / arxivQueries.length)}`;
      const xml = await fetchText(url, { fetchImpl });
      for (const entry of parseArxivAtom(xml)) {
        if (paperSeen.has(entry.arxivId)) {
          paperSeen.get(entry.arxivId).discoveredBy.push(q.label);
          continue;
        }
        paperSeen.set(entry.arxivId, { ...entry, hfPaperUrl: null, upvotes: 0, discoveredBy: [q.label] });
        stats.papersArxiv++;
      }
    } catch (err) {
      warnings.push(`arXiv query ${q.label} failed: ${failure(err)}`);
      if (err.status === 429 || err.status === 403) break;
    }
  }

  // Keep targeted papers even when the daily feed fills its own limit.
  const papers = [...paperSeen.values()].filter(p => !excluded.has("paper:" + p.arxivId));
  const targetQuery = p => p.discoveredBy.find(q => q.startsWith("arxiv-"));
  const selectedPapers = freshFirst(papers, p => history.has("paper:" + p.arxivId), rows => {
    const targeted = diversify(rows.filter(targetQuery), targetQuery);
    const daily = rows.filter(p => !targetQuery(p));
    return diversify([...targeted, ...daily], p => Boolean(targetQuery(p)));
  }).slice(0, paperLimit);

  // Attempt each cross-link once, including broken links. Cross-links use the
  // same detail budgets as direct searches.
  const hfTried = new Set(pickedHf.map(item => item.key));
  const ghTried = new Set(githubRepos.map(r => "gh:" + r.fullName.toLowerCase()));
  const linked = [
    ...githubRepos.flatMap(r => r.linkedHfModels.map(id => [id, "github"])),
    ...selectedPapers.filter(p => p.hfModel).map(p => [p.hfModel, "paper"]),
  ];
  for (const [id, source] of linked) {
    if (hfTried.size >= hfDetailLimit || hfTried.size - pickedHf.length >= 6) break;
    const key = "hf:" + id.toLowerCase();
    if (hfTried.has(key) || excluded.has(key)) continue;
    hfTried.add(key);
    try {
      const detail = await inspectHfModel(id, { fetchImpl });
      if (detail) hfModels.push({ ...detail, discoveredBy: ["crosslink-from-" + source] });
    } catch (err) {
      warnings.push(`HF link ${id} failed: ${failure(err)}`);
    }
  }
  const ghSearchCount = ghTried.size;
  for (const { githubRepo: id } of selectedPapers) {
    if (ghTried.size >= ghDetailLimit || ghTried.size - ghSearchCount >= 6) break;
    if (!REPOSITORY.test(id)) continue;
    const key = "gh:" + id.toLowerCase();
    if (ghTried.has(key) || excluded.has(key)) continue;
    ghTried.add(key);
    try {
      const detail = await inspectGitHubRepo(id, { fetchImpl, warnings });
      if (detail) githubRepos.push({ ...detail, discoveredBy: ["crosslink-from-paper"] });
    } catch (err) {
      warnings.push(`GitHub link ${id} failed: ${failure(err)}`);
    }
  }
  stats.hfInspected = hfModels.length;
  stats.papersSelected = selectedPapers.length;
  return {
    capturedAt, focus, customQuery,
    plan: { hf: hfQueries, github: ghQueries, arxiv: arxivQueries, hfDetailLimit, ghDetailLimit, paperLimit },
    stats, warnings, hfModels, githubRepos, papers: selectedPapers,
  };
}
