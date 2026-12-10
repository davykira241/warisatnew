import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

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

test("Android WebView touch forwarding coalesces touchmove without dropping gesture boundaries", () => {
  const bridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  assert.ok(bridge.includes("function pumpInputQueue()"));
  assert.ok(bridge.includes("payload.type === 'touchmove'"));
  assert.ok(bridge.includes("last?.type === 'touchmove'"));
  assert.ok(bridge.includes("touchstart, touchend et touchcancel ne sont jamais supprimés"));
  assert.ok(bridge.includes("InAppBrowser.dispatchInputEvent(payload)"));
});

test("Android touch layout keeps native browser gestures separate from horizontal toolbar scrolling", () => {
  assert.match(html, /html\.android-native-browser-active #browser-viewport\s*\{[^}]*touch-action:\s*none/s);
  assert.match(html, /\.tv-nav-scroll\s*\{[^}]*touch-action:\s*pan-x/s);
  assert.match(html, /-webkit-overflow-scrolling:\s*touch/);
});

test("Android native DNS resolver supports Google DNS, LAN DNS and system fallback", () => {
  const dns = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatDnsResolver.java"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatMediaPlayer.java"), "utf8");
  assert.ok(dns.includes("DnsOverHttps"));
  assert.ok(dns.includes("https://1.1.1.1/dns-query"));
  assert.ok(dns.includes("8, 8, 8, 8"));
  assert.ok(dns.includes("(byte) 192, (byte) 168, 1, (byte) 254"));
  assert.ok(dns.includes("Dns.SYSTEM.lookup(host)"));
  assert.ok(dns.includes("new DatagramSocket()"));
  assert.ok(patcher.includes("WARISAT_DNS_V1"));
  assert.ok(patcher.includes("okhttp-dnsoverhttps:4.12.0"));
  assert.ok(patcher.includes("WARISAT_VIEWPORT_MIXED_V1"));
  assert.ok(patcher.includes("MIXED_CONTENT_ALWAYS_ALLOW"));
  assert.ok(patcher.includes("setLoadWithOverviewMode(false)"));
  assert.ok(patcher.includes("setTextZoom(100)"));
  assert.ok(patcher.includes("WarisatDnsResolver.java"));
  assert.ok(player.includes(".dns(new WarisatDnsResolver())"));
});

test("Media3 native player is wired into the generated Android activity", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatMediaPlayer.java"), "utf8");
  assert.ok(patcher.includes("new WarisatMediaPlayer(this, getBridge())"));
  assert.ok(patcher.includes("WarisatNativeMedia"));
  assert.ok(patcher.includes("media3-exoplayer-hls"));
  assert.ok(player.includes("new ExoPlayer.Builder(activity)"));
  assert.ok(player.includes("application/x-mpegURL"));
  assert.ok(player.includes("application/dash+xml"));
});
test("native Media3 JavaScript and Android interfaces use the same 4-argument play contract", () => {
  const bridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-media-entry.js"), "utf8");
  const browserEntry = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-browser-entry.js"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatMediaPlayer.java"), "utf8");

  assert.ok(browserEntry.includes("android-native-media-entry.js"));
  assert.ok(bridge.includes("bridge.play(media.url, title, allowHttp, referer)"));
  assert.ok(patcher.includes("public void play(String url, String title, boolean allowHttp, String referer)"));
  assert.ok(player.includes("public void play(String rawUrl, String title, boolean allowHttp, String referer)"));
});

test("native Media3 scopes cookies to each redirect request and enforces HTTP consent", () => {
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatMediaPlayer.java"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(player.includes("new OkHttpClient.Builder()"));
  assert.ok(player.includes("CookieManager.getInstance().getCookie(original.url().toString())"));
  assert.ok(player.includes('response.headers("Set-Cookie")'));
  assert.ok(player.includes("!allowHttpForActivePlayback"));
  assert.ok(player.includes("followSslRedirects(allowHttpForActivePlayback)"));
  assert.ok(patcher.includes("media3-datasource-okhttp"));
});

test("Android native adblock rules keep DNS proxy active and preserve video hosts", () => {
  const policy = fs.readFileSync(path.join(repositoryRoot, "scripts/android/popup-policy.mjs"), "utf8");
  assert.ok(policy.includes('urlRegex: "^https?://.*$"'));
  assert.ok(policy.includes('action: "continue"'));
  assert.ok(policy.indexOf('action: "continue"') > policy.indexOf('action: "cancel"'));
});

test("Android media requests bypass the buffered native proxy while ad rules stay in front", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.ok(patcher.includes("WARISAT_MEDIA_PROXY_BYPASS_V1"));
  assert.ok(patcher.includes("shouldBypassWarisatMediaProxy(request)"));
  assert.ok(patcher.includes('name.equalsIgnoreCase("Range")'));
  assert.ok(patcher.includes('accept.contains("video/")'));
  assert.ok(patcher.includes('".m3u8 .mpd .mp4'));
  assert.ok(patcher.indexOf("NativeProxyRule.Action.CANCEL") < patcher.indexOf("shouldBypassWarisatMediaProxy(request)"));
  assert.ok(patcher.includes("return null;"));
});

test("Android phone UI and remote pages use fitted viewport sizing", () => {
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  assert.match(html, /-webkit-text-size-adjust:\s*100%/);
  assert.match(html, /text-size-adjust:\s*100%/);
  assert.match(html, /--warisat-ui-font-size:\s*clamp\(13px,\s*min\(1\.05vw,\s*1\.7vh\),\s*18px\)/);
  assert.match(html, /--warisat-ui-font-size:\s*clamp\(12px,\s*min\(3\.4vw,\s*1\.75vh\),\s*14px\)/);
  assert.match(html, /#tv-top-bar\s*\{[^}]*height:\s*clamp\(48px,\s*6vh,\s*64px\)/s);
  assert.match(html, /#browser-viewport\s*\{[^}]*top:\s*clamp\(48px,\s*6vh,\s*64px\)/s);
  assert.ok(patcher.includes("setLoadWithOverviewMode(true)"));
});

test("Android player exposes selectable aspect ratios and maximum stream resolutions", () => {
  const player = fs.readFileSync(path.join(repositoryRoot, "scripts/android/WarisatMediaPlayer.java"), "utf8");
  const mediaBridge = fs.readFileSync(path.join(repositoryRoot, "scripts/android-native-media-entry.js"), "utf8");
  const patcher = fs.readFileSync(path.join(repositoryRoot, "scripts/patch-android-mainactivity.cjs"), "utf8");
  for (const ratio of ["screen", "auto", "16:9", "16:10", "21:9", "4:3", "19:9", "19:10"]) {
    assert.ok(html.includes(`<option value="${ratio}">`), `Missing video aspect option: ${ratio}`);
    assert.ok(player.includes(`case "${ratio}"`) || player.includes(`case "${ratio}":`) || player.includes(`"${ratio}".equals(preferredAspectRatio)`));
  }
  for (const resolution of ["1280x720", "1366x768", "1920x1080", "2560x1440"]) {
    assert.ok(html.includes(`value="${resolution}"`), `Missing resolution option: ${resolution}`);
    assert.ok(mediaBridge.includes(`"${resolution}"`), `Missing JS resolution mapping: ${resolution}`);
  }
  assert.ok(player.includes("DefaultTrackSelector"));
  assert.ok(player.includes(".setMaxVideoSize(maximumVideoWidth, maximumVideoHeight)"));
  assert.ok(player.includes("AspectRatioFrameLayout.RESIZE_MODE_ZOOM"));
  assert.ok(player.includes("AspectRatioFrameLayout.RESIZE_MODE_FIT"));
  assert.ok(patcher.includes("public void setDisplaySettings(String aspectRatio, int maxWidth, int maxHeight)"));
  assert.ok(html.includes("settings.videoAspect || 'screen'"));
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
  assert.ok(patcher.includes("setImmersiveMode(isAndroidTV())"));
  assert.ok(patcher.includes("public boolean isAndroidTV()"));
  assert.ok(html.includes("function isAndroidTVDevice()"));
  assert.ok(html.includes("setAndroidImmersiveMode(isAndroidTVDevice())"));
  assert.ok(html.includes('id="tv-menu-reveal"'));
  assert.ok(html.includes("revealButton?.classList.remove('hidden')"));
  assert.ok(html.includes("revealButton?.classList.add('hidden')"));
  assert.ok(html.includes("if (key === 'ArrowUp' && menuHidden)"));
  assert.ok(!html.includes("Authentification TV : la carte doit tenir"));
  assert.ok(html.includes('class="auth-card relative rounded-[24px] p-6 sm:p-8 space-y-6"'));
  assert.ok(!html.includes("max-height: calc(100dvh - 16px)"));
});

test("authentication screen uses orientation-aware card layouts without scrolling", () => {
  assert.ok(html.includes("#auth-screen {"));
  assert.ok(html.includes("height: 100dvh;"));
  assert.ok(html.includes("overflow: hidden;"));
  assert.ok(html.includes('id="auth-screen" class="fixed inset-0 z-40 flex items-center justify-center overflow-hidden"'));
  assert.ok(!html.includes('id="auth-screen" class="fixed inset-0 z-40 flex items-center justify-center p-4 sm:p-6 overflow-y-auto'));
  assert.ok(html.includes("@media (orientation: landscape) and (min-width: 560px)"));
  assert.ok(html.includes('grid-template-areas:'));
  assert.ok(html.includes('"brand tabs"'));
  assert.ok(html.includes('"brand form"'));
  assert.ok(html.includes("@media (orientation: portrait), (max-width: 559px)"));
  assert.ok(html.includes("@media (max-height: 700px)"));
  assert.ok(html.includes('class="auth-background-layer absolute inset-0 overflow-hidden pointer-events-none"'));
  assert.ok(html.includes('class="auth-content relative z-10 w-full"'));
  assert.ok(html.includes('id="auth-card"'));
  assert.ok(html.includes('id="auth-brand-block"'));
  assert.ok(html.includes('id="auth-tabs"'));
  assert.ok(html.includes('id="auth-footer"'));
});
