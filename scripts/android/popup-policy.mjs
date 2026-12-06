const BLOCKED_POPUP_HOSTS = Object.freeze([
  "doubleclick.net", "googlesyndication.com", "googleadservices.com",
  "adservice.google.com", "adnxs.com", "pubmatic.com", "openx.net",
  "rubiconproject.com", "criteo.com", "taboola.com", "outbrain.com",
  "popads.net", "popcash.net", "propellerads.com", "exoclick.com",
  "trafficjunky.com", "adsterra.com", "juicyads.com", "onclickads.net"
]);

function isHostOrSubdomain(hostname, domain) {
  return hostname === domain || hostname.endsWith("." + domain);
}

/**
 * Known-ad popup filtering with an allow-in-app default for HTTP(S).
 * Unknown cross-origin destinations are retained because player pages commonly
 * live on a different host from the catalogue. about:blank is transient and
 * must remain available for scripts that populate a popup before navigation.
 */
export function classifyAndroidPopup(rawUrl, baseUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { action: "defer", reason: "url-not-yet-known" };
  }

  const candidate = rawUrl.trim();
  if (candidate.toLowerCase() === "about:blank") {
    return { action: "allow-transient", url: "about:blank", external: false };
  }

  let parsed;
  try {
    parsed = new URL(candidate, baseUrl);
  } catch {
    return { action: "block", reason: "invalid-url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { action: "block", reason: "unsupported-scheme" };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_POPUP_HOSTS.some(domain => isHostOrSubdomain(hostname, domain))) {
    return { action: "block", reason: "known-advertising-host", hostname };
  }

  let external = false;
  try {
    external = Boolean(baseUrl) && parsed.origin !== new URL(baseUrl).origin;
  } catch {
    external = true;
  }
  return { action: "allow-in-app", url: parsed.href, external };
}

/**
 * Build native outbound request rules for the Android WebView.
 * The list is deliberately conservative: unknown domains and media CDNs remain allowed.
 */
export function buildAndroidAdblockRules(enabled) {
  if (!enabled) return [];
  return BLOCKED_POPUP_HOSTS.map(domain => ({
    urlRegex: "^https?://([a-z0-9-]+\\\\.)*" + domain.replace(/\\./g, "\\\\.") + "(?::[0-9]+)?(?:/|\\\\?|#|$)",
    action: "cancel"
  }));
}

export { BLOCKED_POPUP_HOSTS };
