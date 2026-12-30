import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { BRAVE_FILTER_LISTS, BraveAdblockManager } from "./brave-adblock-manager.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const html = fs.readFileSync(path.join(repositoryRoot, "index.html"), "utf8");
const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim().length > 0);

test("index.html contains at least one inline application script", () => {
  assert.ok(inlineScripts.length > 0, "No inline application script was found");
});

test("all inline application scripts compile without syntax errors", () => {
  inlineScripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: `index.inline-${index + 1}.js` }));
  });
});

test("Android app always uses generated local Tailwind CSS before first paint", () => {
  const bootstrap = html.slice(0, html.indexOf("</head>"));
  assert.ok(bootstrap.includes("if (!/Android/i.test(navigator.userAgent)) return;"));
  assert.ok(bootstrap.includes("window.__WARISAT_USE_COMPILED_TAILWIND__ = true;"));
  assert.ok(bootstrap.includes("document.write('<link rel=\"stylesheet\" href=\"./tailwind.css\" data-warisat-tailwind=\"compiled\">')"));
  assert.ok(!bootstrap.includes("document.head.appendChild(stylesheet)"));
  assert.ok(html.includes("if (!window.__WARISAT_USE_COMPILED_TAILWIND__)"));
  assert.ok(!html.includes('<script src="https://cdn.tailwindcss.com"></script>'));
  assert.ok(html.includes('<script defer src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>'));
  assert.ok(html.includes('<script defer src="https://cdn.jsdelivr.net/npm/hls.js@1"></script>'));

  const build = fs.readFileSync(path.join(repositoryRoot, "scripts/build-android.cjs"), "utf8");
  const config = fs.readFileSync(path.join(repositoryRoot, "tailwind.config.cjs"), "utf8");
  const pkg = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  assert.ok(build.includes("tailwindcss', 'lib', 'cli.js"));
  assert.ok(build.includes("tailwind.css"));
  assert.ok(config.includes("./index.html"));
  assert.equal(pkg.devDependencies.tailwindcss, "3.4.17");
});

test("Android login screen avoids startup animation and expensive backdrop compositing", () => {
  assert.match(html, /html\.android-native-app #auth-screen \.auth-card\s*\{[^}]*animation:\s*none !important/s);
  assert.match(html, /html\.android-native-app #auth-screen \.auth-card\s*\{[^}]*backdrop-filter:\s*none !important/s);
  assert.match(html, /html\.android-native-app #auth-screen #auth-brand-logo,[\s\S]*?#auth-bg-image\s*\{[^}]*transform:\s*none !important/s);
});

test("Android phone stays portrait on login and switches to landscape for authenticated sessions", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_PORTRAIT"));
  assert.ok(patcher.includes("public void setOrientation(String orientation)"));
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_LANDSCAPE"));
  assert.match(patcher, /if \(isAndroidTV\(\)\) \{\s*setRequestedOrientation\(ActivityInfo\.SCREEN_ORIENTATION_LANDSCAPE\);/);
  assert.ok(!patcher.includes("SCREEN_ORIENTATION_SENSOR);"));

  const orientationHelperStart = html.indexOf("function setAndroidOrientation(orientation)");
  const orientationHelperEnd = html.indexOf("function setAndroidImmersiveMode(enabled)", orientationHelperStart);
  assert.ok(orientationHelperStart >= 0 && orientationHelperEnd > orientationHelperStart);
  assert.ok(html.slice(orientationHelperStart, orientationHelperEnd).includes("setOrientation?.(nextOrientation)"));

  const authStart = html.indexOf("async function enterAuthenticatedSession(");
  const authEnd = html.indexOf("async function restoreSupabaseSession()", authStart);
  assert.ok(authStart >= 0 && authEnd > authStart);
  assert.ok(html.slice(authStart, authEnd).includes("setAndroidOrientation('landscape')"));

  const logoutStart = html.indexOf("async function logoutSession(");
  const logoutEnd = html.indexOf("// ==================== FONCTIONS ADMINISTRATEUR", logoutStart);
  assert.ok(logoutStart >= 0 && logoutEnd > logoutStart);
  assert.ok(html.slice(logoutStart, logoutEnd).includes("setAndroidOrientation('portrait')"));

  const initStart = html.indexOf("async function initWarisatTV()");
  const initEnd = html.indexOf("window.addEventListener('pageshow'", initStart);
  assert.ok(initStart >= 0 && initEnd > initStart);
  assert.ok(html.slice(initStart, initEnd).includes("setAndroidOrientation('portrait')"));
});

test("low-memory Android TV reduces subscription polling without changing the device heartbeat", () => {
  assert.ok(html.includes("const SUBSCRIPTION_CHECK_INTERVAL_MS = window.__WARISAT_DEVICE_PROFILE__?.lowMemoryTV === true ? 6 * 60 * 60 * 1000 : 10 * 1000;"));
  assert.ok(html.includes("const DEVICE_HEARTBEAT_INTERVAL_MS = 2 * 60 * 1000;"));
});


test("Android fullscreen toggle uses the native immersive window, not DOM fullscreen", () => {
  const start = html.indexOf("async function toggleTVFullscreen()");
  const end = html.indexOf("function updateFullscreenButton()", start);
  assert.ok(start >= 0 && end > start, "toggleTVFullscreen function is present");
  const fullscreenFunction = html.slice(start, end);
  const androidBranch = fullscreenFunction.indexOf("window.Capacitor?.getPlatform?.() === 'android'");
  const domFullscreen = fullscreenFunction.indexOf("requestFullscreen");
  assert.ok(androidBranch >= 0, "Android has a dedicated fullscreen branch");
  assert.ok(domFullscreen > androidBranch, "Android exits before the DOM Fullscreen API fallback");
  assert.ok(fullscreenFunction.includes("setAndroidImmersiveMode(!currentlyImmersive)"));
  assert.ok(fullscreenFunction.includes("scheduleAndroidNativeBrowserBoundsSync()"));
  assert.ok(html.includes("document.documentElement.classList.contains('android-immersive-active')"));
});

test("Android WebView touch forwarding coalesces touchmove without dropping gesture boundaries", () => {
  const bridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  assert.ok(bridge.includes("function pumpInputQueue()"));
  assert.ok(bridge.includes("payload.type === 'touchmove'"));
  assert.ok(bridge.includes("last?.type === 'touchmove'"));
  assert.ok(bridge.includes("Les événements tactiles structurants et les clics conservent leur ordre."));
  assert.ok(bridge.includes("InAppBrowser.dispatchInputEvent(payload)"));
});

test("Android touch layout keeps native browser gestures separate from horizontal toolbar scrolling", () => {
  assert.match(html, /html\.android-native-browser-active #browser-viewport\s*\{[^}]*touch-action:\s*none/s);
  assert.match(html, /\.tv-nav-scroll\s*\{[^}]*touch-action:\s*pan-x/s);
  assert.match(html, /-webkit-overflow-scrolling:\s*touch/);
});

test("streamProxy tries Android DNS first and caches validated answers briefly", () => {
  const resolver = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatDnsResolver.java"), "utf8");
  const lookupStart = resolver.indexOf("public List<InetAddress> lookup(String hostname)");
  const lookupEnd = resolver.indexOf("private List<InetAddress> cacheAndReturn", lookupStart);
  assert.ok(lookupStart >= 0 && lookupEnd > lookupStart);
  const lookup = resolver.slice(lookupStart, lookupEnd);
  assert.ok(lookup.indexOf("Dns.SYSTEM.lookup(asciiHost)") < lookup.indexOf("queryDoh(asciiHost, \"dns.google\""));
  assert.ok(lookup.includes("dnsResultCache.get"));
  assert.ok(resolver.includes("DNS_RESULT_CACHE_TTL_MS = 30000L"));
  assert.ok(lookup.includes("validateAnswers(system, host)"));
  assert.ok(lookup.includes("queryDoh(asciiHost, \"dns.google\""));
  assert.ok(lookup.includes("queryServer(inetAddress(GOOGLE_DNS), asciiHost)"));
  const tvFallbackStart = lookup.indexOf("if (tvAi) {");
  const tvCloudflare = lookup.indexOf("cloudflare-dns.com", tvFallbackStart);
  const googleUdp = lookup.indexOf("queryServer(inetAddress(GOOGLE_DNS), asciiHost)", tvFallbackStart);
  assert.ok(tvFallbackStart >= 0 && tvCloudflare > tvFallbackStart && tvCloudflare < googleUdp,
    "TV uses encrypted Cloudflare DNS before clear-text DNS fallback");
  const nonTvFallbackStart = lookup.indexOf("if (!tvAi) {");
  const lanFallback = lookup.indexOf("if (isLanDnsReachable())", nonTvFallbackStart);
  const nonTvCloudflare = lookup.indexOf("cloudflare-dns.com", nonTvFallbackStart);
  assert.ok(nonTvFallbackStart >= 0 && nonTvCloudflare > lanFallback,
    "non-TV resolver order preserves its previous LAN-before-Cloudflare fallback");
});

test("Android browsing keeps native DNS for ordinary pages while media uses streamProxy DNS", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const resolver = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatDnsResolver.java"), "utf8");
  const streamProxy = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatStreamProxy.java"), "utf8");

  assert.ok(patcher.includes("WarisatDnsResolver.java"));
  assert.ok(patcher.includes("WarisatStreamProxy.java"));
  assert.ok(patcher.includes("WarisatDnsResolverTest.java"));
  assert.ok(patcher.includes("com.squareup.okhttp3:okhttp:4.12.0"));
  assert.ok(resolver.includes("8, 8, 8, 8"));
  assert.ok(resolver.includes("(byte) 192, (byte) 168, 1, (byte) 254"));
  assert.ok(resolver.includes("Dns.SYSTEM.lookup(asciiHost)"));
  assert.ok(resolver.includes("route.isDefaultRoute() && router.equals(route.getGateway())"));
  assert.ok(resolver.includes("isPublicAddress"));
  assert.ok(streamProxy.includes("new InetSocketAddress(LOOPBACK, 0)"));
  assert.ok(streamProxy.includes("Proxy.Type.HTTP"));
  assert.ok(streamProxy.includes("handleConnect"));
  assert.ok(streamProxy.includes("isAuthorized"));
  assert.ok(streamProxy.includes("isPublicAddress(address)"));
  const dnsPolicyStart = streamProxy.indexOf("static boolean shouldAttemptDnsFallback");
  const dnsPolicyEnd = streamProxy.indexOf("private synchronized OkHttpClient getWebViewProxyClient", dnsPolicyStart);
  assert.ok(dnsPolicyStart >= 0 && dnsPolicyEnd > dnsPolicyStart);
  assert.ok(streamProxy.slice(dnsPolicyStart, dnsPolicyEnd).includes("return !systemDnsResolved;"));
  assert.ok(!streamProxy.slice(dnsPolicyStart, dnsPolicyEnd).includes("return mainFrame ||"));
  assert.ok(streamProxy.includes("STREAM_BUFFER_SIZE = 64 * 1024"));
  assert.ok(!streamProxy.includes('builder.header("Accept-Encoding", "identity")'));
  assert.ok(!streamProxy.includes('request.header("Accept-Encoding", "identity")'));
  assert.match(streamProxy, /byte\[\] buffer = new byte\[STREAM_BUFFER_SIZE\];[\s\S]*?output\.write\(buffer, 0, read\);[\s\S]*?\}\s*output\.flush\(\);/);
  const dnsFallbackStart = streamProxy.indexOf("public WebResourceResponse interceptDnsFallbackRequest");
  const dnsFallbackEnd = streamProxy.indexOf("private static WebResourceResponse createNavigationRedirectResponse", dnsFallbackStart);
  assert.ok(dnsFallbackStart >= 0 && dnsFallbackEnd > dnsFallbackStart);
  assert.ok(!streamProxy.slice(dnsFallbackStart, dnsFallbackEnd).includes('Accept-Encoding", "identity'));
  assert.ok(player.includes('--socks=127.0.0.1:'));
  assert.ok(player.includes('--socks-user='));
  assert.ok(player.includes('--socks-pwd='));
  assert.ok(streamProxy.includes("handleSocks5Client(client, rawInput, output)"));
  assert.ok(streamProxy.includes("dnsResolver.lookup(host)"));
  assert.ok(streamProxy.includes("connectToPublicAddress(addresses, destinationPort)"));
  assert.ok(streamProxy.includes("isSocksAuthorized(suppliedUsername, suppliedPassword)"));
  assert.ok(streamProxy.includes("constantTimeMatches(SOCKS_USERNAME, username)"));
  assert.ok(streamProxy.includes("constantTimeMatches(expected, password)"));
  assert.ok(browser.includes("outboundProxyRules: []"));

  assert.ok(patcher.includes("WarisatNativeAdblock.shouldBlockRequest(request, warisatRequestInitiatorUrl, view.getContext())"));
  assert.ok(patcher.includes("WARISAT_BRAVE_DIRECT_FILTER_V5"));
  assert.ok(patcher.includes("WARISAT_BRAVE_NAVIGATION_FILTER_V4"));
  assert.ok(patcher.includes('private volatile String warisatRequestInitiatorUrl = "";'));
  assert.ok(patcher.includes("WARISAT_REQUEST_INITIATOR_PAGE_START_V1"));
  assert.ok(patcher.includes("view.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);"));
  assert.ok(patcher.includes("Re-apply the mixed-content policy on the UI thread before page subresources start."));
  assert.ok(patcher.includes("WARISAT_REQUEST_INITIATOR_HISTORY_V1"));
  assert.ok(patcher.includes("super.onPageStarted(view, url, favicon);"));
  assert.ok(patcher.includes("public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {"));
  const directFilterStart = patcher.indexOf("const directFilter = [");
  const directFilterEnd = patcher.indexOf("].join(String.fromCharCode(10));", directFilterStart);
  assert.ok(directFilterStart >= 0 && directFilterEnd > directFilterStart);
  assert.ok(!patcher.slice(directFilterStart, directFilterEnd).includes("view.getUrl()"));
  assert.ok(patcher.slice(directFilterStart, directFilterEnd).includes("warisatRequestInitiatorUrl"));
  const navigationFilterStart = patcher.indexOf("const navigationFilter = [");
  const navigationFilterEnd = patcher.indexOf("].join(String.fromCharCode(10));", navigationFilterStart);
  assert.ok(navigationFilterStart >= 0 && navigationFilterEnd > navigationFilterStart);
  assert.ok(!patcher.slice(navigationFilterStart, navigationFilterEnd).includes("view.getUrl()"));
  assert.ok(patcher.slice(navigationFilterStart, navigationFilterEnd).includes("warisatRequestInitiatorUrl"));
  assert.ok(patcher.includes("const unsafeWebViewUrlLookup = 'WarisatNativeAdblock.shouldBlockRequest(request, view.getUrl())'"));
  assert.ok(patcher.includes("if (inAppBrowserDialog.includes(unsafeWebViewUrlLookup))"));
  assert.ok(patcher.includes("inAppBrowserDialog = inAppBrowserDialog.replaceAll("));
  assert.ok(patcher.includes("'WarisatNativeAdblock.shouldBlockRequest(request)'"));

  assert.ok(patcher.includes("].join('" + String.fromCharCode(92) + "n');"));
  assert.ok(patcher.includes("WARISAT_VIEWPORT_MIXED_V1"));
  assert.ok(patcher.includes("MIXED_CONTENT_ALWAYS_ALLOW"));
  assert.ok(patcher.includes("compatibilityMixedContentSetting"));
  assert.ok(patcher.includes("inAppBrowserDialog.replace(compatibilityMixedContentSetting, mixedContentSetting)"));
  assert.ok(patcher.includes("setLoadWithOverviewMode(false)"));
  assert.ok(patcher.includes("setTextZoom(100)"));
});
test("Brave Android filtering is native JNI and does not delegate every request to JavaScript", () => {
  const native = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatNativeAdblock.java"), "utf8");
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const manager = fs.readFileSync(path.join(repositoryRoot, "scripts/android/brave-adblock-manager.mjs"), "utf8");
  const installer = fs.readFileSync(path.join(repositoryRoot, "scripts/install-brave-native-android.cjs"), "utf8");
  const rust = fs.readFileSync(path.join(repositoryRoot, "brave-adblock-android/src/lib.rs"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(native.includes("public static boolean shouldBlockRequest(WebResourceRequest request)"));
  assert.ok(native.includes("shouldBlockRequest(request, fallbackSourceUrl, null)"));
  assert.ok(native.includes("shouldBlockRequest(WebResourceRequest request, String fallbackSourceUrl, Context context)"));
  assert.ok(native.includes("resolveRequestSource(headers, fallbackSourceUrl)"));
  assert.ok(native.includes('return mainFrame ? "document" : "subdocument";'));
  assert.ok(native.includes("nativeShouldBlock(handle, url, source, type, method)"));
  assert.match(native, /close\(\);\s*activeInstance = this;\s*if \(!LIBRARY_LOADED\)/);
  assert.ok(native.includes("INSPECTED_REQUESTS.incrementAndGet()"));
  assert.ok(native.includes("private static final String[] KNOWN_AD_HOSTS"));
  assert.ok(native.includes("instance.adsEnabled && isKnownAdHost(host)"));
  assert.ok(native.includes("BLOCKED_REQUESTS.incrementAndGet()"));
  assert.ok(browser.includes("brave-native"));
  assert.ok(browser.includes("outboundProxyRules: []"));
  assert.ok(!browser.includes("addProxyHandler"));
  assert.ok(manager.includes("native.setProtectionOptions(this.options.ads, this.options.trackers)"));
  assert.ok(installer.includes("ee.forgr.capacitor_inappbrowser"));
  assert.ok(installer.includes("private ee.forgr.capacitor_inappbrowser.WarisatNativeAdblock"));
  assert.ok(rust.includes("Java_ee_forgr_capacitor_1inappbrowser_WarisatNativeAdblock_nativeShouldBlock"));
  assert.ok(patcher.includes("WarisatNativeAdblock.shouldBlockRequest(request, warisatRequestInitiatorUrl, view.getContext())"));
  assert.ok(patcher.includes("unsafeWebViewUrlLookup"));
  assert.ok(browser.includes("inspectedRequests: engineStatus.inspectedRequests"));
  assert.ok(browser.includes("classifyAndroidPopup(event.url, parentUrl"));
  assert.ok(browser.includes("Redirection publicitaire de pop-up bloquée"));
});

test("LibVLC native player is wired into the generated Android activity", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  assert.ok(patcher.includes("new WarisatVlcPlayer(this, getBridge())"));
  assert.ok(patcher.includes("public boolean isWarisatAndroidTV()"));
  assert.ok(patcher.includes("WarisatNativeMedia"));
  assert.ok(player.includes("if (isAndroidTV() && smartBufferingEpisodes >= 2 && !criticalMemory)"));
  assert.ok(player.includes("if (!isAndroidTV()) return;"));
  assert.ok(patcher.includes("org.videolan.android:libvlc-all:"));
  assert.ok(player.includes("new LibVLC(activity.getApplicationContext(), options)"));
  assert.ok(player.includes("new Media(libVlc, uri)"));
  assert.ok(player.includes('media.addOption(":preferred-resolution=" + preferredResolution)'));
});
test("native LibVLC JavaScript and Android interfaces use the same 4-argument play contract", () => {
  const bridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-vlc-entry.js"), "utf8");
  const browserEntry = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");

  assert.ok(browserEntry.includes("android-native-vlc-entry.js"));
  assert.ok(bridge.includes("bridge.play(media.url, title, allowHttp, referer)"));
  assert.ok(patcher.includes("public void play(String url, String title, boolean allowHttp, String referer)"));
  assert.ok(player.includes("public void play(String rawUrl, String title, boolean allowHttp, String referer)"));
});

test("LibVLC direct playback keeps HTTP opt-in and documents WebView cookie fallback", () => {
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  const proxy = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatStreamProxy.java"), "utf8");
  const docs = fs.readFileSync(path.join(repositoryRoot, "ANDROID_BUILD.md"), "utf8");
  assert.ok(player.includes('if ("http".equals(scheme) && !allowHttp)'));
  assert.ok(player.includes("streamProxy.setSocksHttpAllowed(allowHttp)"));
  assert.ok(proxy.includes("setSocksHttpAllowed(boolean allowed)"));
  assert.ok(proxy.includes("socksHttpAllowed"));
  assert.ok(docs.includes("Les cookies de la WebView ne sont pas encore synchronisés vers LibVLC"));
});

test("Brave cosmetic scripts are never injected outside the Films server", () => {
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const start = browser.indexOf("async function applyBraveCosmeticFilters(webViewId, pageUrl)");
  const end = browser.indexOf("function clearGenericCosmeticSelectors", start);
  assert.ok(start >= 0 && end > start);
  const cosmetic = browser.slice(start, end);
  assert.ok(cosmetic.includes("!filmsProtectionActive || !adBlockEnabled"));
  assert.ok(cosmetic.includes("if (!options.ads && !options.trackers) return;"));
});

test("Android native adblock category options are wired to separate Brave engines", () => {
  const bridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const manager = fs.readFileSync(path.join(repositoryRoot, "scripts/android/brave-adblock-manager.mjs"), "utf8");
  const policy = fs.readFileSync(path.join(repositoryRoot, "scripts/android/popup-policy.mjs"), "utf8");
  assert.ok(bridge.includes("async function setAdblockOption(key, enabled, previousValue)"));
  const cosmeticRuntime = fs.readFileSync(path.join(repositoryRoot, "scripts/android/brave-cosmetic-runtime.mjs"), "utf8");
  assert.ok(cosmeticRuntime.includes("resources.injectedScript"));
  assert.ok(bridge.includes("applyBraveCosmeticFilters(event.id || activeWebViewId, event.url)"));
  assert.ok(bridge.includes("setAdblockOption,"));
  assert.ok(bridge.includes("settings: { enabled: adBlockEnabled, ...options }"));
  assert.ok(manager.includes('categories: ["ads"]'));
  assert.ok(manager.includes('categories: ["trackers"]'));
  assert.ok(manager.includes("setOptions(options = {})"));
  assert.ok(manager.includes("categoryReady"));
  assert.ok(manager.includes("native.check(category, url"));
  assert.ok(manager.includes("native.cosmeticResources(category, url)"));
  assert.ok(manager.includes("native.hiddenClassIdSelectors("));
  assert.ok(manager.includes("Brave adblock-rust (Android JNI native)"));
  const nativeBridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatNativeAdblock.java"), "utf8");
  const rustEngine = fs.readFileSync(path.join(repositoryRoot, "brave-adblock-android/src/lib.rs"), "utf8");
  const workflow = fs.readFileSync(path.join(repositoryRoot, ".github/workflows/build-android.yml"), "utf8");
  assert.ok(nativeBridge.includes("System.loadLibrary(\"warisat_brave_adblock\")"));
  assert.ok(nativeBridge.includes("nativeCreateEngine"));
  assert.ok(rustEngine.includes("FilterSet::new(true)"));
  assert.ok(rustEngine.includes("Engine::new_with_filter_set(filter_set)"));
  assert.ok(rustEngine.includes("engine.check_network_request"));
  assert.ok(workflow.includes("cargo-ndk"));
  assert.ok(workflow.includes("aarch64-linux-android"));
  assert.ok(policy.includes("options.enabled !== false"));
  assert.ok(policy.includes("options.enabled !== false"));
  assert.ok(bridge.includes("enabled: adBlockEnabled && getProtectionOptions().popups"));
  assert.ok(!bridge.includes("enabled: filmsProtectionActive && adBlockEnabled && getProtectionOptions().popups"));
});

test("Android adblock counters refresh while the settings drawer is open", () => {
  assert.ok(html.includes("let androidAdblockStatsRefreshTimer = null;"));
  assert.ok(html.includes("function startAndroidAdblockStatsRefresh()"));
  assert.ok(html.includes("function stopAndroidAdblockStatsRefresh()"));
  assert.ok(html.includes("window.WarisatAndroidBrowser?.getAdblockStatus?.() || null"));
  assert.ok(html.includes("}, 1000);"));
  assert.ok(html.includes("startAndroidAdblockStatsRefresh();"));
  assert.ok(html.includes("stopAndroidAdblockStatsRefresh();"));
  assert.ok(html.includes("androidAdblockStatsRefreshTimer !== null"));
});

test("Android touch toolbar avoids MIUI translucent-layer tap artifacts", () => {
  assert.ok(html.includes("@media (pointer:coarse) and (max-width:700px)"));
  assert.ok(html.includes("-webkit-backdrop-filter:none !important;"));
  assert.ok(html.includes("backdrop-filter:none !important;"));
  assert.ok(html.includes("background:rgba(14,15,20,.94);"));
  assert.ok(html.includes("-webkit-tap-highlight-color:transparent;"));
  assert.ok(html.includes("transform:translate3d(-50%,0,0);"));
});

test("Android protection controls persist their state and call the native bridge", () => {
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  assert.ok(html.includes("window.getTVSettings = getTVSettings"));
  assert.ok(html.includes("adBlock: typeof parsed.adBlock === 'boolean' ? parsed.adBlock : true"));
  assert.ok(html.includes("adBlock: true,"));
  assert.ok(html.includes("ads: typeof protectionOptions.ads === 'boolean' ? protectionOptions.ads : true"));
  assert.ok(html.includes("trackers: typeof protectionOptions.trackers === 'boolean' ? protectionOptions.trackers : true"));
  assert.ok(browser.includes("let adBlockEnabled = true;"));
  assert.ok(html.includes("function isAndroidProtectionRuntime()"));
  assert.ok(html.includes("window.WarisatAndroidBrowser.setAdblockOption(key, Boolean(enabled), previous)"));
  assert.ok(html.includes("master.disabled = false;"));
  assert.ok(html.includes("checkbox.disabled = !settings.enabled;"));
  assert.ok(html.includes("if (!isAndroid && !window.warisatDesktop)"));
  assert.ok(html.includes("Aperçu Web : préférences mémorisées"));
  assert.ok(!html.includes("La protection native est disponible dans WariSat Desktop."));
  assert.ok(html.includes("protectionOptions: {"));
});

test("Android DNS fallback hook is injected with real Java line breaks, not a commented literal escape", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const start = patcher.indexOf("const dnsFallbackHook = [");
  const end = patcher.indexOf("inAppBrowserDialog = inAppBrowserDialog.replace(dnsFallbackAnchor", start);
  assert.ok(start >= 0 && end > start, "DNS fallback hook generator is present");
  const hook = patcher.slice(start, end);
  assert.ok(hook.includes("].join(String.fromCharCode(10));"));
  assert.doesNotMatch(hook, /\.join\('\\\\n'\)/);
  assert.ok(hook.includes("interceptDnsFallbackRequest(request)"));
});

test("Android WebView keeps native networking and applies WariSat DNS only when required", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  const streamProxy = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatStreamProxy.java"), "utf8");
  const dnsResolver = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatDnsResolver.java"), "utf8");

  assert.ok(browser.includes("outboundProxyRules: []"));
  assert.ok(patcher.includes("Media playback uses streamProxy"));
  assert.ok(patcher.includes("shouldBypassWarisatMediaProxy(request)"));
  assert.ok(patcher.includes("interceptMediaRequest(request)"));
  assert.ok(patcher.includes("interceptDnsFallbackRequest(request)"));
  assert.ok(patcher.includes("WARISAT_DNS_FALLBACK_WEBVIEW_HOOK_V1"));
  assert.ok(patcher.includes("WarisatNativeAdblock.shouldBlockRequest(request)"));
  assert.ok(!browser.includes("addProxyHandler"));
  assert.ok(player.includes('--socks=127.0.0.1:'));
  assert.ok(player.includes('--socks-user='));
  assert.ok(player.includes('--socks-pwd='));
  assert.ok(streamProxy.includes("handleSocks5Client(client, rawInput, output)"));
  assert.ok(streamProxy.includes("public WebResourceResponse interceptMediaRequest(WebResourceRequest request)"));
  assert.ok(streamProxy.includes("public WebResourceResponse interceptDnsFallbackRequest(WebResourceRequest request)"));
  assert.ok(streamProxy.includes("request.isForMainFrame()"));
  assert.ok(streamProxy.includes("shouldAttemptDnsFallback"));
  assert.ok(streamProxy.includes("Access-Control-Allow-Origin"));
  assert.ok(streamProxy.includes("Access-Control-Allow-Credentials"));
  assert.ok(dnsResolver.includes("dns.google"));
  assert.ok(dnsResolver.includes("cloudflare-dns.com"));
  assert.ok(dnsResolver.includes("queryDoh"));
  assert.ok(dnsResolver.includes("isSystemResolvable"));
  assert.ok(!patcher.includes("MAX_PROXY_BODY_BYTES"));
  assert.ok(patcher.includes("matchAll(/^dependencies"), "OkHttp must be added to the plugin-level Gradle dependencies block.");
});
test("Android app uses a fitted viewport and a compact full-bleed login card", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.match(html, /-webkit-text-size-adjust:\s*100%/);
  assert.ok(html.includes("html.android-native-app"));
  assert.ok(html.includes("html.android-native-shell {"));
  assert.ok(html.includes("font-size: calc(var(--warisat-ui-font-size) * 0.9);"));
  assert.ok(html.includes("window.WarisatNativeUI?.isAndroidTV?.() === true"));
  assert.ok(html.includes("else root.classList.add('android-native-shell')"));
  assert.ok(html.includes("width: min(56vw, 720px);"));
  assert.ok(html.includes("max-height: calc(100dvh - 20px);"));
  assert.match(html, /text-size-adjust:\s*100%/);
  assert.match(html, /--warisat-ui-font-size:\s*clamp\(13px,\s*min\(1\.05vw,\s*1\.7vh\),\s*18px\)/);
  assert.match(html, /--warisat-ui-font-size:\s*clamp\(12px,\s*min\(3\.4vw,\s*1\.75vh\),\s*14px\)/);
  assert.ok(html.includes("--warisat-menu-height: clamp(54px, 7.2vh, 64px);"));
  assert.ok(html.includes("width: min(calc(100vw - 32px), 1420px);"));
  assert.ok(patcher.includes("setLoadWithOverviewMode(true)"));
  assert.ok(patcher.includes("_webView.setInitialScale(0);"));
});

test("Android phone and TV stay immersive with state-aware orientation", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("setImmersiveMode(true);"));
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_PORTRAIT"));
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_LANDSCAPE"));
  assert.ok(!patcher.includes("setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR);"));
  assert.ok(!patcher.includes("enabled\n                    ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE"));
  assert.ok(html.includes("setAndroidImmersiveMode(isAndroid);"));
  assert.ok(html.includes("setAndroidImmersiveMode(window.Capacitor?.getPlatform?.() === 'android');"));
  assert.ok(!html.includes("setAndroidImmersiveMode(isAndroidTVDevice());"));
});

test("LibVLC TV player exposes selectable aspect ratios and stream resolutions", () => {
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  const mediaBridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-vlc-entry.js"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  for (const ratio of ["screen", "auto", "16:9", "16:10", "21:9", "4:3", "19:9", "19:10"]) {
    assert.ok(html.includes(`<option value="${ratio}">`), `Missing video aspect option: ${ratio}`);
    assert.ok(player.includes(`case "${ratio}"`) || player.includes(`case "${ratio}":`) || player.includes(`"${ratio}".equals(preferredAspectRatio)`));
  }
  for (const resolution of ["1280x720", "1366x768", "1920x1080", "2560x1440"]) {
    assert.ok(html.includes(`value="${resolution}"`), `Missing resolution option: ${resolution}`);
    assert.ok(mediaBridge.includes(`"${resolution}"`), `Missing JS resolution mapping: ${resolution}`);
  }
  assert.ok(player.includes("private String preferredAspectRatio = \"auto\";"));
  assert.ok(player.includes("private String normalizeAspectRatio(String value)"));
  assert.ok(player.includes('player.setAspectRatio(ratio)'));
  assert.ok(player.includes("criticalMemory ? 576 : (lowMemoryTv ? 720 : 1080)"));
  assert.ok(player.includes('media.addOption(":preferred-resolution=" + preferredResolution)'));
  assert.ok(patcher.includes("public void setDisplaySettings(String aspectRatio, int maxWidth, int maxHeight)"));
  assert.ok(html.includes("settings.videoAspect || 'auto'"));
  assert.ok(html.includes("settings.videoResolution || '1920x1080'"));
});

test("Android TV server WebView requests desktop layout while phones keep their normal user agent", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("WARISAT_ANDROID_TV_DESKTOP_UA_V1"));
  assert.ok(patcher.includes('hasSystemFeature("android.software.leanback")'));
  assert.ok(patcher.includes("Windows NT 10.0; Win64; x64"));
  assert.ok(patcher.includes("setUserAgentString(desktopUserAgent)"));
  assert.ok(patcher.includes("setUseWideViewPort(true)"));
  assert.ok(patcher.includes("setLoadWithOverviewMode(true)"));
});

test("Android TV video display preferences are exposed only in Android settings", () => {
  assert.ok(html.includes('id="android-video-display-settings"'));
  assert.ok(html.includes("displaySettings.classList.toggle('hidden', !isAndroid)"));
  assert.ok(html.includes("updateTVSetting('videoAspect', this.value)"));
  assert.ok(html.includes("updateTVSetting('videoResolution', this.value)"));
});


test("Android TV keeps system bars hidden before login and has an accessible menu reveal handle", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("setImmersiveMode(true);"));
  assert.ok(patcher.includes("public boolean isAndroidTV()"));
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_PORTRAIT"));
  assert.ok(patcher.includes("SCREEN_ORIENTATION_SENSOR_LANDSCAPE"));
  assert.match(patcher, /if \(isAndroidTV\(\)\) \{\s*setRequestedOrientation\(ActivityInfo\.SCREEN_ORIENTATION_LANDSCAPE\);/);
  assert.ok(html.includes("function isAndroidTVDevice()"));
  assert.ok(html.includes("setAndroidImmersiveMode(isAndroid);"));
  assert.ok(html.includes("setAndroidImmersiveMode(window.Capacitor?.getPlatform?.() === 'android');"));
  assert.ok(!html.includes("setAndroidImmersiveMode(isAndroidTVDevice());"));
  assert.ok(html.includes('id="tv-menu-reveal"'));
  assert.ok(html.includes("revealButton.classList.remove('hidden', 'menu-reveal-idle')"));
  assert.ok(html.includes("revealButton?.classList.add('hidden')"));
  assert.ok(html.includes("if (key === 'ArrowUp' && menuHidden)"));
  assert.ok(!html.includes("Authentification TV : la carte doit tenir"));
  assert.ok(html.includes('id="auth-card" class="auth-card relative rounded-[24px]"'));
  assert.ok(!html.includes("max-height: calc(100dvh - 16px)"));
});

test("authentication landscape layout stays contained and gives the WariSat logo real size", () => {
  assert.ok(html.includes("width: min(82vw, 820px);"));
  assert.ok(html.includes("width: clamp(160px, 20vw, 240px);"));
  assert.ok(html.includes("width: min(100%, 400px);"));
  assert.ok(html.includes("background: rgba(18, 20, 27, 0.52);"));
  assert.ok(html.includes("backdrop-filter: blur(24px) saturate(145%);"));
  assert.ok(html.includes("animation: authCardEntrance 650ms"));
  assert.ok(html.includes("animation: logoFloatGlow 5.2s ease-in-out infinite;"));
  assert.ok(html.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(html.includes('"brand footer"'));
  assert.ok(html.includes("border-right: 1px solid rgba(255, 255, 255, 0.11);"));
  assert.ok(html.includes("display: none !important;"));
  assert.ok(html.includes("@media (orientation: landscape) and (min-width: 560px)"));
  assert.ok(html.includes("@media (orientation: landscape) and (min-width: 560px) and (max-height: 620px)"));
  assert.ok(html.includes("@media (orientation: portrait), (max-width: 559px)"));
  assert.ok(html.includes('class="auth-background-layer absolute inset-0 overflow-hidden pointer-events-none"'));
  assert.ok(html.includes('id="auth-card"'));
  assert.ok(html.includes('id="auth-brand-logo"'));
  assert.ok(html.includes('class="auth-content relative z-10 w-full"'));
});

test("TV navigation is redesigned as a floating grouped toolbar while preserving all actions", () => {
  for (const id of [
    "tv-top-bar", "tv-menu-reveal", "srv-btn-KO", "srv-btn-VA", "srv-btn-HU", "srv-btn-FILMS",
    "tv-vpn-btn", "tv-settings-open", "tv-admin-btn", "tv-logout-button"
  ]) assert.ok(html.includes('id="' + id + '"'), "Missing toolbar control: " + id);
  for (const group of ["tv-bar-shell", "tv-bar-brand", "tv-bar-navigation", "tv-server-group", "tv-bar-actions", "tv-bar-utilities"]) {
    assert.ok(html.includes(group), "Missing toolbar section: " + group);
  }
  assert.ok(html.includes("width: min(calc(100vw - 32px), 1420px);"));
  assert.ok(html.includes("transform: translate(-50%, calc(-100% - 18px));"));
  assert.ok(html.includes("onfocusin="));
  assert.ok(html.includes("playerLabel.textContent = 'Lecteur WariSat'"));
  assert.ok(html.includes("playerLabel.textContent = 'Lecteur vidéo'"));
  for (const action of ["minimize", "toggle-maximize", "close"]) {
    assert.ok(html.includes('data-window-action="' + action + '"'));
  }
  assert.ok(html.includes('<div class="desktop-window-controls" hidden>'));
  assert.ok(html.includes('#tv-top-bar .desktop-window-controls[hidden] { display:none !important; }'));
  assert.ok(html.includes("document.querySelector('.desktop-window-controls')?.removeAttribute('hidden')"));
  const toolbarMarkup = html.match(/<header id="tv-top-bar"[\s\S]*?<\/header>/)?.[0] || "";
  assert.ok(!toolbarMarkup.includes('id="tv-video-player-open"'));
  assert.ok(html.includes('onclick="closeTVSettingsDrawer(); openVideoPlayer()"'));
});

test("TV menu reveal handle hides after inactivity and wakes on touch or D-pad", () => {
  assert.ok(html.includes("const TV_MENU_REVEAL_IDLE_MS = 4000;"));
  assert.ok(html.includes("function showTVMenuReveal()"));
  assert.ok(html.includes('class="tv-menu-reveal-button fixed'));
  assert.ok(html.includes("revealButton.classList.add('menu-reveal-idle')"));
  assert.ok(html.includes("#tv-menu-reveal.menu-reveal-idle"));
  assert.ok(html.includes("#tv-menu-reveal.tv-menu-reveal-button::before"));
  assert.ok(html.includes("#tv-menu-reveal.tv-menu-reveal-button.hidden { display:none !important; }"));
  assert.ok(html.includes("background:linear-gradient(180deg,rgba(34,35,41,.96),rgba(12,13,17,.94))"));
  assert.ok(html.includes("'pointerdown', 'pointermove'"));
  assert.ok(html.includes("evtName === 'pointermove'"));
  assert.ok(html.includes("evtName === 'mousemove' || evtName === 'mousedown'"));
  assert.ok(html.includes("tvFrame?.addEventListener('pointerenter', wakeMenuRevealFromFrame)"));
  assert.ok(html.includes("tvFrame?.addEventListener('focus', wakeMenuRevealFromFrame)"));
  assert.ok(html.includes("evtName === 'keydown' && isTVNavigationKey(event.key)"));
  assert.ok(html.includes("if (menuHidden && isTVNavigationKey(key)) showTVMenuReveal();"));
});

test("TV toolbar overlays a full-window dark background instead of reserving vertical space", () => {
  const desktopMain = fs.readFileSync(path.join(repositoryRoot, "desktop/main.cjs"), "utf8");
  assert.ok(html.includes('id="browser-viewport"'));
  assert.ok(html.includes('class="fixed inset-0 bg-black"'));
  assert.ok(html.includes("#browser-viewport { top: 0 !important; }"));
  assert.ok(!html.includes("top:calc(var(--warisat-menu-top) + var(--warisat-menu-height) + 8px)"));
  assert.ok(html.includes("background-color: #050507;"));
  assert.ok(html.includes("background: linear-gradient(180deg, rgba(24,25,30,.82), rgba(10,11,15,.74));"));
  assert.ok(desktopMain.includes("backgroundColor: '#050507'"));
});

test("Android CI installs the committed npm dependency lockfile", () => {
  const lock = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package-lock.json"), "utf8"));
  const workflow = fs.readFileSync(path.join(repositoryRoot, ".github/workflows/build-android.yml"), "utf8");
  assert.equal(lock.lockfileVersion, 3);
  assert.ok(lock.packages && lock.packages[""]);
  assert.ok(workflow.includes("npm install --package-lock-only"));
  assert.ok(workflow.includes("npm ci --no-audit --no-fund"));
  assert.ok(workflow.indexOf("Synchronize Capacitor") < workflow.indexOf("Configure Android TV remote keys and media"));
});


test("Brave Android catalogue contains 31 unique filter lists", () => {
  assert.equal(BRAVE_FILTER_LISTS.length, 31);
  assert.equal(new Set(BRAVE_FILTER_LISTS.map(definition => definition.url)).size, 31);
  assert.ok(BRAVE_FILTER_LISTS.some(definition => definition.url.endsWith("/filters-mobile.txt")));
  assert.ok(BRAVE_FILTER_LISTS.some(definition => definition.url.endsWith("/brave-firstparty-cname.txt")));
  assert.ok(BRAVE_FILTER_LISTS.some(definition => definition.url.endsWith("/brave-android-specific.txt")));
  assert.ok(BRAVE_FILTER_LISTS.some(definition => definition.url.endsWith("/brave-unbreak.txt")));
});

test("Brave Android retries temporary list failures and identifies lists still missing", async t => {
  const originalFetch = globalThis.fetch;
  const originalIndexedDB = globalThis.indexedDB;
  const attempts = new Map();
  globalThis.indexedDB = undefined;
  globalThis.fetch = async rawUrl => {
    const url = String(rawUrl);
    const count = (attempts.get(url) || 0) + 1;
    attempts.set(url, count);
    if (url.includes("filters-2022.txt") && count < 3) {
      return { ok: false, status: 503, text: async () => "" };
    }
    if (url.includes("filters-2023.txt")) {
      return { ok: false, status: 503, text: async () => "" };
    }
    return {
      ok: true,
      status: 200,
      text: async () => url.includes("resources.json") ? "[]" : "||ads.example.test^"
    };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = originalIndexedDB;
  });

  const bridge = {
    initialize: () => ({
      ready: true,
      categoryReady: { ads: true, trackers: true }
    }),
    setProtectionOptions: () => {}
  };
  const manager = new BraveAdblockManager({ nativeBridge: bridge });
  const status = await manager.initialize();

  assert.equal(status.ready, true);
  assert.equal(status.totalLists, 31);
  assert.equal(status.loadedLists, 30);
  assert.equal(status.failedLists, 1);
  assert.deepEqual(status.missingLists, ["uAssets filters 2023"]);
  assert.equal(attempts.get(BRAVE_FILTER_LISTS.find(item => item.url.includes("filters-2022.txt")).url), 3);
});


test("Android TV détecte les boîtiers à faible mémoire et applique un rendu allégé", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("getRuntimeProfile()"));
  assert.ok(patcher.includes("manager.isLowRamDevice()"));
  assert.ok(patcher.includes("totalRamMb <= 2048"));
  assert.ok(patcher.includes("FEATURE_TOUCHSCREEN"));
  assert.ok(html.includes("android-tv-low-memory"));
  assert.ok(html.includes("backdrop-filter: none !important"));
  assert.ok(html.includes("animation-duration: 0.001ms !important"));
});

test("Android TV transmet les relâchements et répétitions du D-pad", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  assert.ok(patcher.includes('event.getAction() == KeyEvent.ACTION_UP ? "up" : "down"'));
  assert.ok(patcher.includes("event.getRepeatCount()"));
  assert.ok(browser.includes("buildRemoteKeyScript(key, repeatCount, action)"));
  assert.ok(html.includes("if (action === 'up')"));
  assert.ok(html.includes("menuHidden && isAndroidNativeBrowserOpen()"));
});

test("Android TV à faible mémoire diffère le préchargement Brave et libère LibVLC inactif", () => {
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const manager = fs.readFileSync(path.join(repositoryRoot, "scripts/android/brave-adblock-manager.mjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatVlcPlayer.java"), "utf8");
  assert.ok(browser.includes("Les listes Brave ne sont chargées qu\'à l\'ouverture du serveur Films."));
  assert.ok(browser.includes("filmsProtectionActive = Boolean(filmsServer)"));
  assert.ok(browser.includes("await braveAdblock.release()"));
  assert.ok(browser.includes("fetchConcurrency: () => getTvSmartPolicy().fetchConcurrency"));
  assert.ok(manager.includes("Math.min(concurrency, downloadPending.length)"));
  assert.ok(player.includes("isLowMemoryTV()"));
  assert.ok(player.includes('media.addOption(":network-caching=" + activeSmartProfile.networkCachingMs)'));
  assert.ok(player.includes('media.addOption(":live-caching=" + activeSmartProfile.networkCachingMs)'));
  assert.ok(player.includes('media.addOption(":preferred-resolution=" + preferredResolution)'));
  assert.ok(player.includes("releasePlayerInstance()"));
  assert.ok(player.includes("public void trimMemory()"));
});


test("email confirmation never silently registers a browser and Android returns to the native app", () => {
  assert.ok(html.includes("window.__WARISAT_EMAIL_CONFIRMATION_LANDING__"));
  assert.ok(html.includes("window.history.replaceState"));
  assert.ok(html.includes("emailRedirectTo: signupRedirectTo"));
  assert.ok(html.includes("window.location.origin"));
  assert.ok(html.includes("com.warisat.android://auth/callback"));
  assert.ok(html.includes("showAuthAlert('Adresse e-mail confirmée."));
  const pkg = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["@capacitor/app"], "^8.0.0");
  const browser = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  assert.ok(browser.includes("import { App } from '@capacitor/app'"));
  assert.ok(browser.includes("App.addListener('appUrlOpen'"));
  assert.ok(browser.includes("App.getLaunchUrl()"));
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("WARISAT_AUTH_DEEP_LINK_V1"));
  assert.ok(patcher.includes('android:scheme="com.warisat.android"'));
});

