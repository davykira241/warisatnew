# WariSat Desktop — Local Adaptive Media Engine

This branch adds a local adaptive playback coordinator to WariSat Desktop. It is deliberately not an online LLM or a cloud AI service: the AI component is a small deterministic policy engine that classifies media, chooses between the existing MPV process and the existing HTML5/HLS.js player, and updates a local preference from observed playback outcomes.

## Design

- **MPV remains the native engine.** It is launched as a child process and controlled through a local JSON IPC pipe/socket. No Chromium Pepper/PPAPI plugin is used.
- **HTML5/HLS.js is the compatible browser engine.** HLS and browser-compatible formats may use it first; transport/native formats continue to prefer MPV.
- **Fallback is limited to pre-playback failures.** Format, decoder, unsupported-engine, process-crash and local-proxy setup failures can select the other compatible engine once. DNS, network, HTTP/server and authentication failures do not trigger a blind engine switch. A failure after playback has started is reported, not silently switched.
- **HLS uses the local stream proxy.** The proxy rewrites nested variant playlists, media segments and key URIs into opaque loopback tokens, forwards range requests, preserves relevant response headers and adds the CORS headers HLS.js needs.
- **Proxy security remains enforced.** The listener binds to loopback, tokens expire, upstream URLs are kept in the main process, DNS results are checked and pinned to prevent a rebinding race, redirects are revalidated, and private/link-local/mapped-private addresses are rejected.
- **Cookies are scoped per request.** Electron's cookie store is queried by target host/path. Cookie host-only/domain scope, path, Secure and expiry flags are respected; cookies are not forwarded blindly across unrelated redirect hosts.
- **Headers are allowlisted.** Only Origin, Referer and User-Agent are relayed by the browser proxy. Authorization and unknown sensitive headers keep playback on MPV; they are not persisted by the AI policy.
- **Download-source selection is local and deterministic.** The AI ranks sources observed in the same Films player frame, prefers a verified HLS master playlist when its video variants and any separate audio rendition are complete VOD playlists, and falls back to a verified VOD media playlist or a direct video file. A deterministic preflight through the authenticated loopback proxy rejects live, incomplete, encrypted, protected, unavailable, or audio-only sources before N_m3u8DL-RE starts. Signed URLs and session headers remain in the main process and are never written to the AI profile. This is local source analysis, not a cloud LLM, and cannot guarantee a downloadable source when the provider does not expose an accessible, authorized video resource.\n- **Learning is local and aggregate-only.** A SHA-256 profile key is derived from origin, media kind, extension and header class. The persisted profile stores only attempt/success/failure counters and bounded average startup latency. Full URLs, query strings, signed tokens, headers and cookie values are never stored in the AI profile.
- **No branch merge is automatic.** All changes remain on desktop-ai-media-engine; main (Desktop 4.8.0) is the stable baseline.

## Selection policy

1. HLS and browser-compatible audio/video formats are eligible for HTML5/HLS.js.
2. MKV, AVI, FLV, MPEG transport streams and other native-oriented formats prefer MPV.
3. Safe proxy-compatible request headers (Origin, Referer, User-Agent) can accompany browser playback through the local proxy. Authorization is not sent through that proxy.
4. After at least three results per available engine, the policy may prefer the more reliable engine. When reliability is equivalent, it may prefer an engine whose measured average startup is at least 30% faster.
5. Only one fallback is attempted for one playback session.

## Validation

The Node test suite covers selection and failure categories; local learning and persistence privacy; MPV JSON event forwarding; detected media metadata; proxy token secrecy, HLS rewriting, cookie scoping, CORS headers and private-address rejection; and syntax/wiring of the Electron main/preload/renderer integration.

A successful CI build verifies packaging and tests, not real-world playback with every third-party stream provider. The branch still needs manual tests against the Films server, including HLS redirects, alternate CDN hosts, server-side authorization, subtitles/keys, seeking/range requests, and MPV decoder errors.
