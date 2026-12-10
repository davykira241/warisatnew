const BLOCKED_POPUP_HOSTS = Object.freeze([
  "doubleclick.net", "googlesyndication.com", "googleadservices.com",
  "adservice.google.com", "adnxs.com", "pubmatic.com", "openx.net",
  "rubiconproject.com", "criteo.com", "taboola.com", "outbrain.com",
  "popads.net", "popcash.net", "propellerads.com", "exoclick.com",
  "trafficjunky.com", "adsterra.com", "juicyads.com", "onclickads.net",
  "adcolony.com", "adsrvr.org", "appnexus.com", "bidswitch.net",
  "casalemedia.com", "demdex.net", "flashtalking.com", "moatads.com",
  "smartadserver.com", "teads.tv", "yieldmo.com", "zedo.com",
  "mgid.com", "revcontent.com", "media.net", "scorecardresearch.com",
  "quantserve.com",
  "adform.net", "adroll.com", "adskeeper.com", "advertising.com",
  "bidvertiser.com", "clickadu.com", "clickaine.com", "exdynsrv.com",
  "hilltopads.net", "monetag.com", "onclkds.com", "onclickalgo.com",
  "propellerclick.com", "pushground.com", "trafficstars.com",
  "triplelift.com", "undertone.com", "vidoomy.com", "sharethrough.com",
  "springserve.com", "spotx.tv", "acp-ad.com", "ad-maven.com"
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
export function classifyAndroidPopup(rawUrl, baseUrl, options = {}) {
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
  if (options.enabled !== false && BLOCKED_POPUP_HOSTS.some(domain => isHostOrSubdomain(hostname, domain))) {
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
export function buildAndroidAdblockRules(settings) {
  const enabled = typeof settings === "boolean" ? settings : Boolean(settings?.enabled && settings?.popups !== false);
  const rules = enabled
    ? BLOCKED_POPUP_HOSTS.map(domain => ({
        urlRegex: "^https?://([a-z0-9-]+\\.)*" + domain.split(".").join("\\.") + "(?::[0-9]+)?(?:/|\\?|#|$)",
        action: "cancel"
      }))
    : [];

  // The final CONTINUE rule keeps all other HTTP(S) requests on the native
  // OkHttp transport, so WariSat's DoH resolver is used even when ad blocking
  // is off. Keep it last so it cannot shadow the ad-domain CANCEL rules.
  rules.push({
    urlRegex: "^https?://.*$",
    action: "continue"
  });
  return rules;
}

export { BLOCKED_POPUP_HOSTS };
