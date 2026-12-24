// ---- In-page & worker instrumentation (self-contained functions for addInitScript / CDP) ----

export function workerProbe() {
  if (self.__perf) return;
  const s = self.__perf = { memories: [], canvases: [], bitmaps: [], urls: new Map() };
  const wrap = (obj, name, after) => {
    const orig = obj?.[name];
    if (!orig) return;
    obj[name] = function (...args) {
      const res = orig.apply(this, args);
      try { after(res, args, this); } catch {}
      return res;
    };
  };
  const OrigMemory = WebAssembly.Memory;
  WebAssembly.Memory = new Proxy(OrigMemory, {
    construct(target, args) {
      const mem = Reflect.construct(target, args);
      s.memories.push(new WeakRef(mem));
      return mem;
    },
  });
  wrap(URL, "createObjectURL", (url, [blob]) => s.urls.set(url, blob?.size || 0));
  wrap(URL, "revokeObjectURL", (_, [url]) => s.urls.delete(url));
  const trackBitmap = p => Promise.resolve(p).then(b => { if (b) s.bitmaps.push(new WeakRef(b)); }, () => {});
  wrap(self, "createImageBitmap", trackBitmap);
  if (self.OffscreenCanvas) {
    wrap(OffscreenCanvas.prototype, "transferToImageBitmap", trackBitmap);
    wrap(OffscreenCanvas.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  s.read = () => {
    const live = arr => arr.map(r => r.deref()).filter(Boolean);
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    const pixels = arr => ({ n: arr.filter(c => c.width).length, mb: +(sum(arr.map(c => c.width * c.height * 4)) / 1e6).toFixed(2) });
    return {
      urls: { n: s.urls.size, mb: +(sum([...s.urls.values()]) / 1e6).toFixed(2) },
      canvases: pixels(live(s.canvases)),
      bitmaps: pixels(live(s.bitmaps)),
      wasm_mb: +(sum(live(s.memories).map(m => m.buffer.byteLength)) / 1e6).toFixed(2),
    };
  };
}

export function pageProbe(hideGpu) {
  if (hideGpu) {
    Object.defineProperty(Object.getPrototypeOf(navigator), "gpu", { configurable: true, get: () => undefined });
  }
  if (self.NetworkInformation) {
    Object.defineProperty(NetworkInformation.prototype, "effectiveType", { configurable: true, get: () => "4g" });
  }
  const s = self.__perf = {
    longtasks: [],
    memories: [],
    canvases: [],
    bitmaps: [],
    urls: new Map(),
    downloads: new Map(),
    workersCreated: 0,
    workersTerminated: 0,
    audioCreated: 0,
    audioClosed: 0,
    audioRefs: [],
    rafActive: false,
    rafId: 0,
    rafLast: 0,
    rafMaxGap: 0,
    rafFrames: 0,
    rafDrop50: 0,
    rafDrop100: 0,
  };
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) s.longtasks.push([e.startTime, e.duration]);
    }).observe({ type: "longtask", buffered: true });
  } catch {}

  const wrap = (obj, name, after) => {
    const orig = obj?.[name];
    if (!orig) return;
    obj[name] = function (...args) {
      const res = orig.apply(this, args);
      try { after(res, args, this); } catch {}
      return res;
    };
  };

  const OrigMemory = WebAssembly.Memory;
  WebAssembly.Memory = new Proxy(OrigMemory, {
    construct(target, args) {
      const mem = Reflect.construct(target, args);
      s.memories.push(new WeakRef(mem));
      return mem;
    },
  });
  wrap(URL, "createObjectURL", (url, [blob]) => s.urls.set(url, blob?.size || 0));
  wrap(URL, "revokeObjectURL", (_, [url]) => {
    s.urls.delete(url);
    const download = s.downloads.get(url);
    if (download) download.revoked_ms = Math.round(performance.now() - download.started);
  });
  document.addEventListener("click", event => {
    const link = event.target.closest?.("a[download]");
    if (link && s.urls.has(link.href)) s.downloads.set(link.href, { started: performance.now() });
  }, true);
  const trackBitmap = p => Promise.resolve(p).then(b => { if (b) s.bitmaps.push(new WeakRef(b)); }, () => {});
  wrap(self, "createImageBitmap", trackBitmap);
  if (self.OffscreenCanvas) {
    wrap(OffscreenCanvas.prototype, "transferToImageBitmap", trackBitmap);
    wrap(OffscreenCanvas.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  if (self.HTMLCanvasElement) {
    wrap(HTMLCanvasElement.prototype, "getContext", (_, __, c) => {
      if (!c.__perfSeen) { s.canvases.push(new WeakRef(c)); c.__perfSeen = true; }
    });
  }
  if (self.Worker) {
    const OrigWorker = self.Worker;
    self.Worker = new Proxy(OrigWorker, {
      construct(target, args) {
        const w = Reflect.construct(target, args);
        s.workersCreated++;
        const origTerm = w.terminate.bind(w);
        let done = false;
        w.terminate = () => {
          if (!done) { done = true; s.workersTerminated++; }
          return origTerm();
        };
        return w;
      },
    });
  }
  if (self.AudioContext) {
    const OrigAudio = self.AudioContext;
    self.AudioContext = new Proxy(OrigAudio, {
      construct(target, args) {
        const ctx = Reflect.construct(target, args);
        s.audioCreated++;
        s.audioRefs.push(new WeakRef(ctx));
        const origClose = ctx.close.bind(ctx);
        let closed = false;
        ctx.close = (...a) => {
          if (!closed) { closed = true; s.audioClosed++; }
          return origClose(...a);
        };
        return ctx;
      },
    });
  }

  s.startFrameWatch = () => {
    if (s.rafId) cancelAnimationFrame(s.rafId);
    s.rafActive = true;
    s.rafLast = performance.now();
    s.rafMaxGap = 0;
    s.rafFrames = 0;
    s.rafDrop50 = 0;
    s.rafDrop100 = 0;
    const tick = now => {
      if (!s.rafActive) return;
      const gap = now - s.rafLast;
      s.rafLast = now;
      s.rafFrames++;
      if (gap > s.rafMaxGap) s.rafMaxGap = gap;
      if (gap > 50) s.rafDrop50++;
      if (gap > 100) s.rafDrop100++;
      s.rafId = requestAnimationFrame(tick);
    };
    s.rafId = requestAnimationFrame(tick);
    return performance.now();
  };

  s.stopFrameWatch = from => {
    const to = performance.now();
    s.rafActive = false;
    if (s.rafId) cancelAnimationFrame(s.rafId);
    s.rafId = 0;
    let blocked = 0, longest = 0, count = 0;
    for (const [start, dur] of s.longtasks) {
      if (start + dur < from || start > to) continue;
      count++;
      blocked += Math.max(0, dur - 50);
      if (dur > longest) longest = dur;
    }
    return {
      blocked_ms: Math.round(blocked),
      longest_task_ms: Math.round(longest),
      long_task_count: count,
      max_raf_gap_ms: Math.round(s.rafMaxGap),
      raf_frames: s.rafFrames,
      dropped_50ms: s.rafDrop50,
      dropped_100ms: s.rafDrop100,
    };
  };

  s.read = () => {
    const live = arr => arr.map(r => r.deref()).filter(Boolean);
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    const pixels = arr => ({ n: arr.filter(c => c.width).length, mb: +(sum(arr.map(c => c.width * c.height * 4)) / 1e6).toFixed(2) });
    const openAudio = live(s.audioRefs).filter(c => c.state !== "closed").length;
    return {
      urls: { n: s.urls.size, mb: +(sum([...s.urls.values()]) / 1e6).toFixed(2) },
      canvases: pixels(live(s.canvases)),
      bitmaps: pixels(live(s.bitmaps)),
      wasm_mb: +(sum(live(s.memories).map(m => m.buffer.byteLength)) / 1e6).toFixed(2),
      workers_page: { created: s.workersCreated, terminated: s.workersTerminated },
      audio_contexts: { open: openAudio, created: s.audioCreated, closed: s.audioClosed },
    };
  };
}
