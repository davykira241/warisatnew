package __PACKAGE_NAME__;

import android.content.Context;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

public final class WarisatNativeAdblock {
    private static final boolean LIBRARY_LOADED;

    static {
        boolean loaded;
        try {
            System.loadLibrary("warisat_brave_adblock");
            loaded = true;
        } catch (Throwable error) {
            loaded = false;
        }
        LIBRARY_LOADED = loaded;
    }

    private static volatile WarisatNativeAdblock activeInstance;
    private static volatile Context dnsAiContext;
    private static volatile boolean dnsAiRequestedEnabled;
    private static final AtomicLong INSPECTED_REQUESTS = new AtomicLong(0);
    private static final AtomicLong BLOCKED_REQUESTS = new AtomicLong(0);

    // Network-level fallback synchronized with popup-policy.mjs. The Brave
    // engine remains the primary ruleset; these known ad hosts are blocked even
    // when a provider list is temporarily unavailable or has no page context.
    private static final String[] KNOWN_AD_HOSTS = {
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "adservice.google.com",
        "adnxs.com",
        "pubmatic.com",
        "openx.net",
        "rubiconproject.com",
        "criteo.com",
        "taboola.com",
        "outbrain.com",
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "exoclick.com",
        "trafficjunky.com",
        "adsterra.com",
        "juicyads.com",
        "onclickads.net",
        "adcolony.com",
        "adsrvr.org",
        "appnexus.com",
        "bidswitch.net",
        "casalemedia.com",
        "demdex.net",
        "flashtalking.com",
        "moatads.com",
        "smartadserver.com",
        "teads.tv",
        "yieldmo.com",
        "zedo.com",
        "mgid.com",
        "revcontent.com",
        "media.net",
        "scorecardresearch.com",
        "quantserve.com",
        "adform.net",
        "adroll.com",
        "adskeeper.com",
        "advertising.com",
        "bidvertiser.com",
        "clickadu.com",
        "clickaine.com",
        "exdynsrv.com",
        "hilltopads.net",
        "monetag.com",
        "onclkds.com",
        "onclickalgo.com",
        "propellerclick.com",
        "pushground.com",
        "trafficstars.com",
        "triplelift.com",
        "undertone.com",
        "vidoomy.com",
        "sharethrough.com",
        "springserve.com",
        "spotx.tv",
        "acp-ad.com",
        "ad-maven.com"
    };

    private volatile boolean adsEnabled = true;
    private volatile boolean trackersEnabled = true;
    private long adsHandle;
    private long trackersHandle;
    private String lastError;

    private static native long nativeCreateEngine(String filterListsJson, String resourcesJson);
    private static native String nativeCheck(long handle, String url, String sourceUrl, String requestType, String method);
    private static native boolean nativeShouldBlock(long handle, String url, String sourceUrl, String requestType, String method);
    private static native String nativeCosmeticResources(long handle, String pageUrl);
    private static native String nativeHiddenClassIdSelectors(long handle, String classesJson, String idsJson, String exceptionsJson);
    private static native void nativeDestroyEngine(long handle);
    private static native boolean nativeLibraryAvailable();

    public WarisatNativeAdblock() {
        activeInstance = this;
    }

    @JavascriptInterface
    public void setProtectionOptions(boolean ads, boolean trackers) {
        adsEnabled = ads;
        trackersEnabled = trackers;
    }

    /** Direct WebView request filtering: no JS round-trip and no HTTP proxy. */
    public static boolean shouldBlockRequest(WebResourceRequest request) {
        return shouldBlockRequest(request, null, null);
    }

    public static boolean shouldBlockRequest(WebResourceRequest request, String fallbackSourceUrl) {
        return shouldBlockRequest(request, fallbackSourceUrl, null);
    }

    /** Shared request policy for both the Capacitor and managed InAppBrowser WebViews. */
    public static boolean shouldBlockRequest(WebResourceRequest request, String fallbackSourceUrl, Context context) {
        INSPECTED_REQUESTS.incrementAndGet();
        if (context != null) {
            dnsAiContext = context.getApplicationContext();
            WarisatDnsAiPolicy.attachContext(dnsAiContext);
            if (WarisatDnsAiPolicy.isEnabled() != dnsAiRequestedEnabled) {
                WarisatDnsResolver.setTvSmartAiEnabled(dnsAiContext, dnsAiRequestedEnabled);
            }
        }
        WarisatNativeAdblock instance = activeInstance;
        if (instance == null || request == null) return false;
        synchronized (instance) {
            String scheme = request.getUrl() == null ? "" : request.getUrl().getScheme();
            if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) return false;

            String host = request.getUrl() == null ? null : request.getUrl().getHost();
            Map<String, String> headers = request.getRequestHeaders();
            String sourceUrl = resolveRequestSource(headers, fallbackSourceUrl);
            String type = requestType(request, headers);

            if (instance.adsEnabled && isKnownAdHost(host)) {
                WarisatDnsAiPolicy.recordKnownAdDomain(context != null ? context : dnsAiContext, host);
                BLOCKED_REQUESTS.incrementAndGet();
                return true;
            }

            if (instance.adsEnabled && isLikelyMediaRequestForTesting(
                request.getUrl() == null ? "" : request.getUrl().toString(), headers, type)) {
                WarisatDnsAiPolicy.recordMediaDomain(context != null ? context : dnsAiContext, host);
            }

            if (instance.adsEnabled && WarisatDnsAiPolicy.isAllowedDomain(host)) {
                return false; // Explicit local allow overrides filter-list matches for this exact host.
            }
            if (instance.adsEnabled && WarisatDnsAiPolicy.isBlocked(host)) {
                BLOCKED_REQUESTS.incrementAndGet();
                return true;
            }

            if (instance.adsHandle == 0 && instance.trackersHandle == 0) return false;
            String url = request.getUrl() == null ? "" : request.getUrl().toString();
            String method = request.getMethod() == null ? "GET" : request.getMethod();
            boolean adsBlocked = instance.adsEnabled
                && instance.shouldBlock(instance.adsHandle, url, sourceUrl, type, method);
            boolean trackersBlocked = instance.trackersEnabled
                && instance.shouldBlock(instance.trackersHandle, url, sourceUrl, type, method);
            if (adsBlocked) {
                WarisatDnsAiPolicy.recordAdSignal(context != null ? context : dnsAiContext,
                    host, sourceUrl, type);
            }
            if (adsBlocked || trackersBlocked) BLOCKED_REQUESTS.incrementAndGet();
            return adsBlocked || trackersBlocked;
        }
    }

    @JavascriptInterface
    public void setDnsAiEnabled(boolean enabled) {
        boolean changed = dnsAiRequestedEnabled != enabled;
        dnsAiRequestedEnabled = enabled;
        Context context = dnsAiContext;
        if (context != null && (changed || WarisatDnsAiPolicy.isEnabled() != enabled)) {
            WarisatDnsResolver.setTvSmartAiEnabled(context, enabled);
        }
    }

    @JavascriptInterface
    public String getDnsAiStatus() {
        return WarisatDnsResolver.getTvSmartAiStatus();
    }

    @JavascriptInterface
    public boolean allowDnsDomain(String domain) {
        return WarisatDnsAiPolicy.allowDomain(dnsAiContext, domain);
    }

    static boolean isLikelyMediaRequestForTesting(String rawUrl, Map<String, String> headers, String requestType) {
        if ("media".equalsIgnoreCase(requestType)) return true;
        String url = rawUrl == null ? "" : rawUrl.toLowerCase(Locale.ROOT);
        int queryAt = url.indexOf('?');
        String path = queryAt >= 0 ? url.substring(0, queryAt) : url;
        for (String extension : new String[] { ".m3u8", ".mpd", ".mp4", ".m4v", ".m4s", ".ts", ".mts", ".cmfv", ".cmfa", ".aac", ".m4a", ".mp3", ".ogg", ".oga", ".wav", ".webm", ".mkv", ".mov", ".avi", ".flv", ".mpg", ".mpeg", ".vob", ".key" }) {
            if (path.endsWith(extension)) return true;
        }
        String range = header(headers, "range");
        if (!range.isEmpty()) return true;
        String accept = header(headers, "accept").toLowerCase(Locale.ROOT);
        if (accept.contains("video/") || accept.contains("audio/")
            || accept.contains("application/x-mpegurl")
            || accept.contains("application/vnd.apple.mpegurl")
            || accept.contains("application/dash+xml")) return true;
        return url.matches(".*(?:format|type|mime|output)=(?:hls|mpegurl|m3u8|dash|mpd|mp4|video)(?:&|$).*");
    }

    private boolean shouldBlock(long handle, String url, String source, String type, String method) {
        if (handle == 0 || !LIBRARY_LOADED) return false;
        try {
            return nativeShouldBlock(handle, url, source, type, method);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean isKnownAdHost(String rawHost) {
        if (rawHost == null || rawHost.trim().isEmpty()) return false;
        String host = rawHost.trim().toLowerCase(Locale.ROOT);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        for (String domain : KNOWN_AD_HOSTS) {
            if (host.equals(domain) || host.endsWith("." + domain)) return true;
        }
        return false;
    }

    static boolean isKnownAdHostForTesting(String host) {
        return isKnownAdHost(host);
    }

    private static String header(Map<String, String> headers, String name) {
        if (headers == null) return "";
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && entry.getKey().equalsIgnoreCase(name)) {
                return entry.getValue() == null ? "" : entry.getValue();
            }
        }
        return "";
    }

    private static String requestType(WebResourceRequest request, Map<String, String> headers) {
        return resolveRequestTypeForTesting(request.isForMainFrame(), headers);
    }

    static String resolveRequestTypeForTesting(boolean mainFrame, Map<String, String> headers) {
        String destination = header(headers, "sec-fetch-dest").toLowerCase(Locale.ROOT);
        switch (destination) {
            case "iframe": case "frame": case "fencedframe": return "subdocument";
            case "document": return mainFrame ? "document" : "subdocument";
            case "script": case "worker": case "sharedworker": return "script";
            case "style": return "stylesheet";
            case "image": return "image";
            case "font": return "font";
            case "audio": case "video": case "track": return "media";
            case "object": case "embed": return "object";
            default: break;
        }
        String accept = header(headers, "accept").toLowerCase(Locale.ROOT);
        if (accept.contains("text/css")) return "stylesheet";
        if (accept.startsWith("image/")) return "image";
        if (accept.startsWith("font/")) return "font";
        if (accept.startsWith("audio/") || accept.startsWith("video/")) return "media";
        if (accept.contains("text/html")) return mainFrame ? "document" : "subdocument";
        return "xmlhttprequest";
    }

    private static String resolveRequestSource(Map<String, String> headers, String fallbackSourceUrl) {
        String referer = header(headers, "referer");
        if (!referer.isEmpty()) return referer;
        if (fallbackSourceUrl != null
            && (fallbackSourceUrl.startsWith("https://") || fallbackSourceUrl.startsWith("http://"))) {
            return fallbackSourceUrl;
        }
        return "";
    }

    static String resolveRequestSourceForTesting(Map<String, String> headers, String fallbackSourceUrl) {
        return resolveRequestSource(headers, fallbackSourceUrl);
    }

    @JavascriptInterface
    public synchronized String initialize(String adsFiltersJson, String trackerFiltersJson, String resourcesJson) {
        // close() releases the old handles and clears activeInstance. Re-publish
        // this instance before returning so WebView request interception can use
        // the freshly built engines (and so a failed load remains diagnosable).
        close();
        activeInstance = this;
        if (!LIBRARY_LOADED) {
            lastError = "La bibliothèque native Brave n'a pas été chargée.";
            return status(false);
        }

        try {
            String resources = resourcesJson == null || resourcesJson.isEmpty() ? "[]" : resourcesJson;
            if (adsFiltersJson != null && !adsFiltersJson.trim().isEmpty() && !"[]".equals(adsFiltersJson.trim())) {
                adsHandle = nativeCreateEngine(adsFiltersJson, resources);
                if (adsHandle == 0) throw new IllegalStateException("Impossible de construire le moteur Brave publicités.");
            }
            if (trackerFiltersJson != null && !trackerFiltersJson.trim().isEmpty() && !"[]".equals(trackerFiltersJson.trim())) {
                trackersHandle = nativeCreateEngine(trackerFiltersJson, resources);
                if (trackersHandle == 0) throw new IllegalStateException("Impossible de construire le moteur Brave anti-tracking.");
            }
            boolean adsReady = adsHandle != 0;
            boolean trackersReady = trackersHandle != 0;
            if (!adsReady && !trackersReady) throw new IllegalStateException("Aucune catégorie de filtres Brave n'a pu être construite.");
            lastError = null;
            JSONObject result = new JSONObject();
            result.put("ready", true);
            result.put("categoryReady", new JSONObject().put("ads", adsReady).put("trackers", trackersReady));
            result.put("error", JSONObject.NULL);
            return result.toString();
        } catch (Throwable error) {
            lastError = error.getMessage() == null ? error.toString() : error.getMessage();
            closeHandles();
            return status(false);
        }
    }

    @JavascriptInterface
    public synchronized String check(String category, String url, String sourceUrl, String requestType, String method) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "{\"shouldBlock\":false,\"rewrittenUrl\":null,\"error\":\"engine-not-ready\"}";
        try {
            return nativeCheck(handle, url, sourceUrl, requestType, method);
        } catch (Throwable error) {
            return "{\"shouldBlock\":false,\"rewrittenUrl\":null,\"error\":\"native-check-failed\"}";
        }
    }

    @JavascriptInterface
    public synchronized String cosmeticResources(String category, String pageUrl) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "{\"hideSelectors\":[],\"proceduralActions\":[],\"exceptions\":[],\"injectedScript\":\"\",\"generichide\":false}";
        try {
            return nativeCosmeticResources(handle, pageUrl);
        } catch (Throwable error) {
            return "{\"hideSelectors\":[],\"proceduralActions\":[],\"exceptions\":[],\"injectedScript\":\"\",\"generichide\":false}";
        }
    }

    @JavascriptInterface
    public synchronized String hiddenClassIdSelectors(String category, String classesJson, String idsJson, String exceptionsJson) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "[]";
        try {
            return nativeHiddenClassIdSelectors(handle, classesJson, idsJson, exceptionsJson);
        } catch (Throwable error) {
            return "[]";
        }
    }

    @JavascriptInterface
    public long getInspectedRequests() {
        return INSPECTED_REQUESTS.get();
    }

    @JavascriptInterface
    public long getBlockedRequests() {
        return BLOCKED_REQUESTS.get();
    }

    static boolean isActiveInstanceForTesting(WarisatNativeAdblock candidate) {
        return activeInstance == candidate;
    }

    @JavascriptInterface
    public synchronized String getStatus() {
        return status(adsHandle != 0 || trackersHandle != 0);
    }

    private String status(boolean ready) {
        try {
            JSONObject result = new JSONObject();
            result.put("ready", ready);
            result.put("categoryReady", new JSONObject().put("ads", adsHandle != 0).put("trackers", trackersHandle != 0));
            result.put("error", lastError == null ? JSONObject.NULL : lastError);
            result.put("nativeLibraryLoaded", LIBRARY_LOADED);
            return result.toString();
        } catch (Exception ignored) {
            return "{\"ready\":false,\"categoryReady\":{\"ads\":false,\"trackers\":false}}";
        }
    }

    private void closeHandles() {
        if (adsHandle != 0) {
            nativeDestroyEngine(adsHandle);
            adsHandle = 0;
        }
        if (trackersHandle != 0) {
            nativeDestroyEngine(trackersHandle);
            trackersHandle = 0;
        }
    }

    /**
     * Releases Brave engines while keeping this object registered for WebView
     * request interception. With both categories disabled and no handles,
     * requests are passed through untouched on non-Films servers.
     */
    @JavascriptInterface
    public synchronized void release() {
        adsEnabled = false;
        trackersEnabled = false;
        if (LIBRARY_LOADED) closeHandles();
        lastError = null;
        activeInstance = this;
    }

    boolean areProtectionOptionsDisabledForTesting() {
        return !adsEnabled && !trackersEnabled;
    }

    public synchronized void close() {
        if (LIBRARY_LOADED) closeHandles();
        if (activeInstance == this) activeInstance = null;
    }
}
