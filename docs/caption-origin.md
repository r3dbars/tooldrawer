# Private YouTube caption origin

A paste into the YouTube link field starts a caption lookup. A typed or prefilled link waits for Get transcript. The browser sends only the validated video ID to ToolDrawer. The app never loads the video for this lookup.

By default the Worker asks YouTube for public captions directly. YouTube can refuse requests from cloud networks. ToolDrawer can instead run its own caption reader on a dedicated, always-on machine. This requires an operator to provision the machine and a private tunnel. Visitors install nothing.

## Operator setup

1. Use Node 24 on an approved, supervised ToolDrawer machine. Provide a private runtime directory and set `CAPTION_SOCKET` to an absolute file path inside it. Give the process a secret `CAPTION_TOKEN` of 32 random bytes encoded as 64 lowercase hex characters.
2. Run `node scripts/caption-origin.mjs` under a process supervisor. The origin listens on the Unix socket only. Configure a named Cloudflare Tunnel on that machine to deliver HTTPS traffic from a dedicated hostname to `unix:/absolute/path/to/socket`. Keep the tunnel credentials on the machine.
3. Set Worker secrets `CAPTION_ORIGIN` to the HTTPS origin without a trailing slash and `CAPTION_TOKEN` to the same shared secret. Neither belongs in the browser, repository, logs or a public URL. Check that an unauthenticated request to the origin returns 404.
4. Verify a public video with captions through ToolDrawer. Compare the exported text, including the final line, with the published captions. Check the response to a video without captions. Remove both Worker secrets to restore direct lookup.

The origin accepts only authenticated GET requests for a single video ID. It coalesces simultaneous lookups of that ID and retains no transcript history. It allows four concurrent lookups and 20 new lookups a minute per process. Set appropriate traffic limits at the public endpoint before a wider rollout. Availability depends on the machine, the tunnel, YouTube and the caption track. Private, restricted and uncaptioned videos are outside this flow.
