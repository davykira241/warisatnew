const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const javaRoot = path.join(root, 'android', 'app', 'src', 'main', 'java');
const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

function findFiles(directory, filename, results = []) {
    if (!fs.existsSync(directory)) return results;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) findFiles(fullPath, filename, results);
        else if (entry.isFile() && entry.name === filename) results.push(fullPath);
    }
    return results;
}

const activities = findFiles(javaRoot, 'MainActivity.java');
if (activities.length !== 1) {
    throw new Error(`MainActivity.java introuvable ou ambiguë (${activities.length} trouvé).`);
}

const activityPath = activities[0];
const currentSource = fs.readFileSync(activityPath, 'utf8');
const packageMatch = currentSource.match(/^package\s+([\w.]+);/m);
if (!packageMatch) throw new Error('Déclaration package introuvable dans MainActivity.java.');

const packageName = packageMatch[1];
const activitySource = `package ${packageName};

import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;

public class MainActivity extends BridgeActivity {
    private boolean immersiveRequested = false;
    private boolean barsRevealEventSent = false;
    private WarisatMediaPlayer warisatMediaPlayer;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (isAndroidTV()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings hostWebSettings = getBridge().getWebView().getSettings();
            hostWebSettings.setUseWideViewPort(true);
            hostWebSettings.setLoadWithOverviewMode(false);
            hostWebSettings.setTextZoom(100);
            hostWebSettings.setSupportZoom(false);
            hostWebSettings.setBuiltInZoomControls(false);
            hostWebSettings.setDisplayZoomControls(false);

            getBridge().getWebView().addJavascriptInterface(
                new WarisatNativeUI(),
                "WarisatNativeUI"
            );
            warisatMediaPlayer = new WarisatMediaPlayer(this, getBridge());
            getBridge().getWebView().addJavascriptInterface(
                new WarisatNativeMedia(),
                "WarisatNativeMedia"
            );
        }

        installSystemBarsRevealListener();
        // Android TV reste en plein écran même avant la connexion ; les téléphones
        // gardent leurs barres système visibles sur l'écran d'identification.
        setImmersiveMode(isAndroidTV());
    }

    private boolean isAndroidTV() {
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
    }

    private final class WarisatNativeUI {
        @JavascriptInterface
        public boolean isAndroidTV() {
            return MainActivity.this.isAndroidTV();
        }

        @JavascriptInterface
        public void setImmersive(boolean enabled) {
            runOnUiThread(() -> setImmersiveMode(enabled));
        }
    }

    private final class WarisatNativeMedia {
        @JavascriptInterface
        public void play(String url, String title, boolean allowHttp, String referer) {
            if (warisatMediaPlayer != null) warisatMediaPlayer.play(url, title, allowHttp, referer);
        }

        @JavascriptInterface
        public void pause() {
            if (warisatMediaPlayer != null) warisatMediaPlayer.pause();
        }

        @JavascriptInterface
        public void resume() {
            if (warisatMediaPlayer != null) warisatMediaPlayer.resume();
        }

        @JavascriptInterface
        public void seekTo(double positionMs) {
            if (warisatMediaPlayer != null) warisatMediaPlayer.seekTo((long) positionMs);
        }

        @JavascriptInterface
        public void setVolume(float volume) {
            if (warisatMediaPlayer != null) warisatMediaPlayer.setVolume(volume);
        }

        @JavascriptInterface
        public void setDisplaySettings(String aspectRatio, int maxWidth, int maxHeight) {
            if (warisatMediaPlayer != null) {
                warisatMediaPlayer.setDisplaySettings(aspectRatio, maxWidth, maxHeight);
            }
        }

        @JavascriptInterface
        public void close() {
            if (warisatMediaPlayer != null) warisatMediaPlayer.close();
        }
    }

    public void setWarisatImmersiveMode(boolean enabled) {
        setImmersiveMode(enabled);
    }

    private void setImmersiveMode(boolean enabled) {
        immersiveRequested = enabled;
        barsRevealEventSent = false;

        if (isAndroidTV()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        } else {
            setRequestedOrientation(
                enabled
                    ? ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                    : ActivityInfo.SCREEN_ORIENTATION_SENSOR
            );
        }

        applySystemBarsMode();
    }

    private void applySystemBarsMode() {
        Window window = getWindow();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attributes = window.getAttributes();
            attributes.layoutInDisplayCutoutMode = immersiveRequested
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
            window.setAttributes(attributes);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(!immersiveRequested);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int bars = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
                if (immersiveRequested) {
                    controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                    controller.hide(bars);
                } else {
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_DEFAULT);
                    controller.show(bars);
                }
            }
            return;
        }

        int immersiveFlags =
            View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;

        window.getDecorView().setSystemUiVisibility(
            immersiveRequested ? immersiveFlags : View.SYSTEM_UI_FLAG_VISIBLE
        );
    }

    private void installSystemBarsRevealListener() {
        View decor = getWindow().getDecorView();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            decor.setOnApplyWindowInsetsListener((view, insets) -> {
                boolean barsVisible =
                    insets.isVisible(WindowInsets.Type.statusBars())
                        || insets.isVisible(WindowInsets.Type.navigationBars());

                if (immersiveRequested && barsVisible && !barsRevealEventSent) {
                    barsRevealEventSent = true;
                    dispatchSystemBarsRevealed();
                } else if (!barsVisible) {
                    barsRevealEventSent = false;
                }

                return insets;
            });
        } else {
            decor.setOnSystemUiVisibilityChangeListener(visibility -> {
                int hiddenFlags = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION;
                boolean barsHidden = (visibility & hiddenFlags) == hiddenFlags;

                if (immersiveRequested && !barsHidden && !barsRevealEventSent) {
                    barsRevealEventSent = true;
                    dispatchSystemBarsRevealed();
                } else if (barsHidden) {
                    barsRevealEventSent = false;
                }
            });
        }
    }

    private void dispatchSystemBarsRevealed() {
        Bridge bridge = getBridge();
        if (bridge != null) {
            bridge.triggerJSEvent("warisatSystemBarsRevealed", "window");
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applySystemBarsMode();
    }

    private boolean dispatchWarisatRemoteKey(String key) {
        Bridge bridge = getBridge();
        if (bridge == null) return false;

        JSObject payload = new JSObject();
        payload.put("key", key);
        bridge.triggerJSEvent("warisatRemoteKey", "window", payload.toString());
        return true;
    }

    private String getWarisatRemoteKey(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
                return "Escape";
            case KeyEvent.KEYCODE_DPAD_UP:
                return "ArrowUp";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "ArrowDown";
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "ArrowLeft";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "ArrowRight";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
                return "Enter";
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                return "MediaPlayPause";
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                return "MediaPlay";
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                return "MediaPause";
            case KeyEvent.KEYCODE_MEDIA_STOP:
                return "MediaStop";
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                return "MediaNextTrack";
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                return "MediaPreviousTrack";
            default:
                return null;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (warisatMediaPlayer != null && warisatMediaPlayer.isVisible()) {
            if (event.getAction() == KeyEvent.ACTION_DOWN
                && (event.getKeyCode() == KeyEvent.KEYCODE_BACK
                    || event.getKeyCode() == KeyEvent.KEYCODE_ESCAPE)) {
                warisatMediaPlayer.close();
                return true;
            }
            if (warisatMediaPlayer.dispatchKeyEvent(event)) return true;
            // Do not leak TV D-pad/media commands into the WariSat toolbar while
            // the native player owns the screen.
            if (getWarisatRemoteKey(event.getKeyCode()) != null) return true;
        }

        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            String key = getWarisatRemoteKey(event.getKeyCode());
            if (key != null && dispatchWarisatRemoteKey(key)) return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (warisatMediaPlayer != null && warisatMediaPlayer.isVisible()) {
            warisatMediaPlayer.close();
            return;
        }
        if (!dispatchWarisatRemoteKey("Escape")) {
            super.onBackPressed();
        }
    }

    @Override
    public void onDestroy() {
        if (warisatMediaPlayer != null) warisatMediaPlayer.release();
        super.onDestroy();
    }
}
// WARISAT_IMMERSIVE_V1
// WARISAT_MEDIA3_V1
`;

if (!currentSource.includes('WARISAT_MEDIA3_V1')) {
    fs.writeFileSync(activityPath, activitySource, 'utf8');
}

if (!fs.existsSync(manifestPath)) {
    throw new Error('AndroidManifest.xml introuvable.');
}

let manifest = fs.readFileSync(manifestPath, 'utf8');
if (manifest.includes('android:usesCleartextTraffic="false"')) {
    manifest = manifest.replace('android:usesCleartextTraffic="false"', 'android:usesCleartextTraffic="true"');
} else if (!manifest.includes('android:usesCleartextTraffic=')) {
    const applicationTag = manifest.indexOf('<application');
    if (applicationTag < 0) throw new Error('Balise application introuvable dans AndroidManifest.xml.');
    manifest = manifest.slice(0, applicationTag) + '<application android:usesCleartextTraffic="true"' + manifest.slice(applicationTag + '<application'.length);
}
const features = [
    '<uses-feature android:name="android.software.leanback" android:required="false" />',
    '<uses-feature android:name="android.hardware.touchscreen" android:required="false" />'
];

for (const feature of features) {
    const featureName = feature.match(/android:name="([^"]+)"/)[1];
    if (!manifest.includes(featureName)) {
        manifest = manifest.replace(/(<application\b)/, `${feature}\n    $1`);
    }
}

const launcherCategory = '<category android:name="android.intent.category.LAUNCHER" />';
const leanbackCategory = '<category android:name="android.intent.category.LEANBACK_LAUNCHER" />';
if (!manifest.includes(leanbackCategory)) {
    if (!manifest.includes(launcherCategory)) {
        throw new Error('Intent filter LAUNCHER introuvable dans AndroidManifest.xml.');
    }
    manifest = manifest.replace(launcherCategory, `${launcherCategory}\n                ${leanbackCategory}`);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');

const appGradlePath = path.join(root, 'android', 'app', 'build.gradle');
if (!fs.existsSync(appGradlePath)) {
    throw new Error('android/app/build.gradle introuvable : le projet Android doit être généré avec Capacitor avant le patch.');
}
let appGradle = fs.readFileSync(appGradlePath, 'utf8');
const media3Version = '1.11.1';
const media3Artifacts = ['media3-exoplayer', 'media3-exoplayer-hls', 'media3-exoplayer-dash', 'media3-datasource-okhttp', 'media3-ui'];
for (const artifact of media3Artifacts) {
    const dependency = 'implementation "androidx.media3:' + artifact + ':' + media3Version + '"';
    if (!appGradle.includes('androidx.media3:' + artifact + ':')) {
        const dependenciesIndex = appGradle.indexOf('dependencies {');
        if (dependenciesIndex < 0) throw new Error('Bloc dependencies introuvable dans android/app/build.gradle.');
        const insertionPoint = appGradle.indexOf('{', dependenciesIndex) + 1;
        appGradle = appGradle.slice(0, insertionPoint) + '\n    ' + dependency + appGradle.slice(insertionPoint);
    }
}
fs.writeFileSync(appGradlePath, appGradle, 'utf8');

const mediaPlayerTemplatePath = path.join(root, 'scripts', 'android', 'WarisatMediaPlayer.java');
if (!fs.existsSync(mediaPlayerTemplatePath)) {
    throw new Error('Template scripts/android/WarisatMediaPlayer.java introuvable.');
}
const mediaPlayerOutputDirectory = path.join(javaRoot, ...packageName.split('.'));
fs.mkdirSync(mediaPlayerOutputDirectory, { recursive: true });
const mediaPlayerSource = fs.readFileSync(mediaPlayerTemplatePath, 'utf8').replace('__PACKAGE_NAME__', packageName);
fs.writeFileSync(path.join(mediaPlayerOutputDirectory, 'WarisatMediaPlayer.java'), mediaPlayerSource, 'utf8');


const inAppBrowserAndroid = path.join(root, 'node_modules', '@capgo', 'capacitor-inappbrowser', 'android');
const inAppBrowserJavaRoot = path.join(inAppBrowserAndroid, 'src', 'main', 'java', 'ee', 'forgr', 'capacitor_inappbrowser');
const inAppBrowserDialogPath = path.join(inAppBrowserJavaRoot, 'WebViewDialog.java');
const inAppBrowserGradlePath = path.join(inAppBrowserAndroid, 'build.gradle');
const dnsResolverTemplatePath = path.join(root, 'scripts', 'android', 'WarisatDnsResolver.java');

if (!fs.existsSync(inAppBrowserDialogPath) || !fs.existsSync(inAppBrowserGradlePath)) {
    throw new Error('Sources Android de @capgo/capacitor-inappbrowser introuvables : impossible d’installer le résolveur DNS natif.');
}

let inAppBrowserGradle = fs.readFileSync(inAppBrowserGradlePath, 'utf8');
const okhttpDependencies = [
    "implementation 'com.squareup.okhttp3:okhttp:4.12.0'",
    "implementation 'com.squareup.okhttp3:okhttp-dnsoverhttps:4.12.0'"
];
const missingOkhttpDependencies = okhttpDependencies.filter(dependency => {
    const artifact = dependency.match(/com\.squareup\.okhttp3:([^:]+):/)[1];
    return !inAppBrowserGradle.includes('com.squareup.okhttp3:' + artifact + ':');
});
if (missingOkhttpDependencies.length > 0) {
    // Select the module dependency block after the Android library plugin,
    // never the buildscript.dependencies block above it.
    const modulePluginIndex = inAppBrowserGradle.indexOf("apply plugin: 'com.android.library'");
    const moduleDependenciesIndex = inAppBrowserGradle.indexOf('dependencies {', modulePluginIndex);
    if (modulePluginIndex < 0 || moduleDependenciesIndex < 0) {
        throw new Error('Bloc dependencies du module Android introuvable dans InAppBrowser.');
    }
    const insertionPoint = moduleDependenciesIndex + 'dependencies {'.length;
    inAppBrowserGradle = inAppBrowserGradle.slice(0, insertionPoint) +
        "\n    " + missingOkhttpDependencies.join("\n    ") +
        inAppBrowserGradle.slice(insertionPoint);
    fs.writeFileSync(inAppBrowserGradlePath, inAppBrowserGradle, 'utf8');
}

if (!fs.existsSync(dnsResolverTemplatePath)) {
    throw new Error('scripts/android/WarisatDnsResolver.java introuvable.');
}
fs.copyFileSync(dnsResolverTemplatePath, path.join(inAppBrowserJavaRoot, 'WarisatDnsResolver.java'));

let inAppBrowserDialog = fs.readFileSync(inAppBrowserDialogPath, 'utf8');
if (!inAppBrowserDialog.includes('WARISAT_DNS_V1')) {
    const methodStart = inAppBrowserDialog.indexOf('    private NativeResponseData performNativeRequest(NativeRequestContext requestContext) throws IOException {');
    if (methodStart < 0) throw new Error('Méthode performNativeRequest introuvable dans InAppBrowser.');
    const methodEnd = inAppBrowserDialog.indexOf('\n    private ', methodStart + 20);
    if (methodEnd < 0) throw new Error('Fin de performNativeRequest introuvable dans InAppBrowser.');

    const dnsAwareMethod = `    private NativeResponseData performNativeRequest(NativeRequestContext requestContext) throws IOException {
        URL url = new URL(requestContext.url);
        if (!ProxyRequestSupport.supportsNativeHttpRequest(url)) {
            throw new IOException("Unsupported proxy URL: " + requestContext.url);
        }

        String method = requestContext.method != null ? requestContext.method : "GET";
        okhttp3.Request.Builder requestBuilder = new okhttp3.Request.Builder().url(requestContext.url);
        Map<String, String> wireHeaders = ProxyRequestSupport.stripCacheValidatorHeaders(requestContext.headers);
        for (Map.Entry<String, String> entry : wireHeaders.entrySet()) {
            String name = entry.getKey();
            String value = entry.getValue();
            if (name == null || value == null || name.equalsIgnoreCase("Host") ||
                name.equalsIgnoreCase("Content-Length") || name.equalsIgnoreCase("Connection") ||
                name.equalsIgnoreCase("Transfer-Encoding") || name.equalsIgnoreCase("Proxy-Connection")) {
                continue;
            }
            requestBuilder.header(name, value);
        }

        final int MAX_PROXY_BODY_BYTES = 8 * 1024 * 1024;
        byte[] bodyBytes = requestContext.base64Body != null && !requestContext.base64Body.isEmpty()
            ? ProxyRequestSupport.decodeBase64Body(requestContext.base64Body)
            : new byte[0];
        if (bodyBytes.length > MAX_PROXY_BODY_BYTES) {
            throw new IOException("WariSat proxy request body exceeds the 8 MiB safety limit.");
        }
        boolean methodNeedsBody = !(method.equalsIgnoreCase("GET") || method.equalsIgnoreCase("HEAD"));
        okhttp3.RequestBody requestBody = methodNeedsBody
            ? okhttp3.RequestBody.create(bodyBytes, (okhttp3.MediaType) null)
            : null;
        requestBuilder.method(method, requestBody);

        try (okhttp3.Response response = WarisatDnsResolver.httpClient().newCall(requestBuilder.build()).execute()) {
            int status = response.code();
            byte[] responseBody = new byte[0];
            if (response.body() != null) {
                okhttp3.ResponseBody body = response.body();
                long declaredLength = body.contentLength();
                if (declaredLength > MAX_PROXY_BODY_BYTES) {
                    throw new IOException("WariSat proxy response exceeds the 8 MiB safety limit; large/media responses must bypass the proxy.");
                }
                java.io.InputStream input = body.byteStream();
                java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream(
                    declaredLength > 0 ? (int) Math.min(declaredLength, MAX_PROXY_BODY_BYTES) : 16384
                );
                byte[] chunk = new byte[16384];
                int read;
                int total = 0;
                while ((read = input.read(chunk)) != -1) {
                    total += read;
                    if (total > MAX_PROXY_BODY_BYTES) {
                        throw new IOException("WariSat proxy response exceeded the 8 MiB safety limit.");
                    }
                    output.write(chunk, 0, read);
                }
                responseBody = output.toByteArray();
            }
            ProxyRequestSupport.ParsedResponseHeaders parsedHeaders =
                ProxyRequestSupport.splitResponseHeaders(response.headers().toMultimap());
            applyResponseCookies(requestContext.url, parsedHeaders.cookieHeaders());
            Map<String, String> responseHeaders = parsedHeaders.responseHeaders();

            String contentType = responseHeaders.get("Content-Type");
            if (contentType == null) contentType = responseHeaders.get("content-type");

            ProxyRequestSupport.ProxiedResponseMetadata normalizedResponse =
                ProxyRequestSupport.normalizeProxiedResponseMetadata(contentType, responseHeaders, requestContext.url);

            return new NativeResponseData(status, normalizedResponse.contentType(), normalizedResponse.headers(), responseBody);
        }
    }
    // WARISAT_DNS_V1
`;
    inAppBrowserDialog = inAppBrowserDialog.slice(0, methodStart) + dnsAwareMethod + inAppBrowserDialog.slice(methodEnd);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}


inAppBrowserDialog = fs.readFileSync(inAppBrowserDialogPath, 'utf8');
if (!inAppBrowserDialog.includes('WARISAT_MEDIA_PROXY_BYPASS_V1')) {
    const cancelAnchor = [
        'if (outboundRule != null && outboundRule.getAction() == NativeProxyRule.Action.CANCEL) {',
        '                            return createCanceledResponse();',
        '                        }'
    ].join('\n');
    if (!inAppBrowserDialog.includes(cancelAnchor)) {
        throw new Error('Point d’insertion du contournement vidéo introuvable dans InAppBrowser.');
    }

    const mediaBypass = [
        '                        // Les réponses natives sont entièrement mises en mémoire par le proxy.',
        '                        // Les ressources vidéo restent sur le réseau normal du WebView.',
        '                        if (shouldBypassWarisatMediaProxy(request)) {',
        '                            Log.d("WarisatMedia", "Streaming laissé au WebView natif : " + request.getUrl().getLastPathSegment());',
        '                            return null;',
        '                        }'
    ].join('\n');
    inAppBrowserDialog = inAppBrowserDialog.replace(cancelAnchor, cancelAnchor + '\n' + mediaBypass);

    const nativeMethodAnchor = '    private NativeResponseData performNativeRequest(NativeRequestContext requestContext) throws IOException {';
    if (!inAppBrowserDialog.includes(nativeMethodAnchor)) {
        throw new Error('Méthode native pour insérer la politique vidéo introuvable.');
    }

    const mediaPolicyMethod = [
        '    private boolean shouldBypassWarisatMediaProxy(WebResourceRequest request) {',
        '        if (request == null || request.getUrl() == null) return false;',
        '',
        '        Uri uri = request.getUrl();',
        '        String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);',
        '        String mediaExtensions = ".m3u8 .mpd .mp4 .m4v .m4s .ts .mts .cmfv .cmfa .aac .m4a .mp3 .ogg .oga .wav .webm .mkv .mov .avi .flv .mpg .mpeg .vob";',
        '        for (String extension : mediaExtensions.split(" ")) {',
        '            if (path.endsWith(extension)) return true;',
        '        }',
        '',
        '        Map<String, String> headers = request.getRequestHeaders();',
        '        if (headers != null) {',
        '            for (Map.Entry<String, String> header : headers.entrySet()) {',
        '                String name = header.getKey() == null ? "" : header.getKey();',
        '                String value = header.getValue() == null ? "" : header.getValue();',
        '                if (name.equalsIgnoreCase("Range") && !value.trim().isEmpty()) return true;',
        '                if (name.equalsIgnoreCase("Accept")) {',
        '                    String accept = value.toLowerCase(Locale.ROOT);',
        '                    if (accept.contains("video/") || accept.contains("audio/") ||',
        '                        accept.contains("application/x-mpegurl") ||',
        '                        accept.contains("application/vnd.apple.mpegurl") ||',
        '                        accept.contains("application/dash+xml")) return true;',
        '                }',
        '            }',
        '        }',
        '',
        '        String query = uri.getEncodedQuery() == null ? "" : uri.getEncodedQuery().toLowerCase(Locale.ROOT);',
        '        return query.matches(".*(?:format|type|mime|output)=(?:hls|mpegurl|m3u8|dash|mpd|mp4|video)(?:&|$).*");',
        '    }',
        '    // WARISAT_MEDIA_PROXY_BYPASS_V1',
        ''
    ].join('\n') + '\n';
    inAppBrowserDialog = inAppBrowserDialog.replace(nativeMethodAnchor, mediaPolicyMethod + nativeMethodAnchor);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

if (!inAppBrowserDialog.includes('WARISAT_VIEWPORT_MIXED_V1')) {
    const viewportAnchor = '_webView.getSettings().setUseWideViewPort(true);';
    if (!inAppBrowserDialog.includes(viewportAnchor)) {
        throw new Error('Réglages de viewport du WebView InAppBrowser introuvables.');
    }
    inAppBrowserDialog = inAppBrowserDialog.replace(viewportAnchor, `${viewportAnchor}
        _webView.getSettings().setLoadWithOverviewMode(true);
        _webView.getSettings().setTextZoom(100);
        _webView.getSettings().setSupportZoom(false);
        _webView.getSettings().setBuiltInZoomControls(false);
        _webView.getSettings().setDisplayZoomControls(false);
        // Compatibility for legacy sites that mix HTTPS pages and HTTP media.
        _webView.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        // WARISAT_VIEWPORT_MIXED_V1`);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

inAppBrowserDialog = fs.readFileSync(inAppBrowserDialogPath, 'utf8');
if (!inAppBrowserDialog.includes('WARISAT_ANDROID_TV_DESKTOP_UA_V1')) {
    const viewportMarker = '        // WARISAT_VIEWPORT_MIXED_V1';
    if (!inAppBrowserDialog.includes(viewportMarker)) {
        throw new Error('Point d’insertion du profil navigateur Android TV introuvable.');
    }
    const tvDesktopProfile = `        // Les téléviseurs Android doivent demander la mise en page bureau du site,
        // comme la version Desktop de WariSat, et non la variante mobile.
        if (getContext().getPackageManager().hasSystemFeature("android.software.leanback")) {
            String currentUserAgent = _webView.getSettings().getUserAgentString();
            java.util.regex.Matcher chromeMatcher =
                java.util.regex.Pattern.compile("Chrome/([0-9.]+)").matcher(currentUserAgent);
            String chromeVersion = chromeMatcher.find() ? chromeMatcher.group(1) : "131.0.0.0";
            String desktopUserAgent =
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/" + chromeVersion + " Safari/537.36";
            _webView.getSettings().setUserAgentString(desktopUserAgent);
            _webView.getSettings().setUseWideViewPort(true);
            _webView.getSettings().setLoadWithOverviewMode(true);
        }
        // WARISAT_ANDROID_TV_DESKTOP_UA_V1
`;
    inAppBrowserDialog = inAppBrowserDialog.replace(viewportMarker, tvDesktopProfile + viewportMarker);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

console.log('MainActivity configurée : écran immersif paysage à la connexion, exception pour l’écran de connexion, et télécommandes Android TV.');