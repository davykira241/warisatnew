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
  assert.match(html, /font-size:\s*14px/);
  assert.match(html, /#tv-top-bar\s*\{[^}]*height:\s*48px/s);
  assert.match(html, /#browser-viewport\s*\{[^}]*top:\s*48px/s);
  assert.ok(patcher.includes("setLoadWithOverviewMode(true)"));
});
