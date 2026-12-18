// Local Wrangler entry only. Exercise the real workerd Request constructor
// without credentials or network calls. All other requests use the app.
import worker from "../src/worker/index.js";
import { forward } from "../src/worker/observability.js";

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== "/__test_delivery") return worker.fetch(request, env, ctx);
    const types = new Set();
    await forward({
      POSTHOG_PROJECT_TOKEN: "synthetic",
      POSTHOG_REGION: "us",
      SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1",
    }, [{ event: "issue", action: "script", tool: "home", surface: "web", visit: crypto.randomUUID(), id: crypto.randomUUID() }],
    async (url, init) => {
      const req = new Request(url, init);
      if (req.redirect === "manual" && req.method === "POST") types.add(req.headers.get("content-type"));
      return new Response();
    });
    const ok = types.has("application/json") && types.has("application/x-sentry-envelope");
    return new Response(ok ? "ok" : "failed", { status: ok ? 200 : 500 });
  },
};
