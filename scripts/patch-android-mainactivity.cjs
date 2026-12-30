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

import android.app.ActivityManager;
import android.app.UiModeManager;
import android.content.ComponentCallbacks2;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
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
    private WarisatVlcPlayer warisatVlcPlayer;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (isAndroidTV()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        } else {
            // L'écran de connexion démarre en portrait sur téléphone.
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings hostWebSettings = getBridge().getWebView().getSettings();
            hostWebSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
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
            warisatVlcPlayer = new WarisatVlcPlayer(this, getBridge());
            getBridge().getWebView().addJavascriptInterface(
                new WarisatNativeMedia(),
                "WarisatNativeMedia"
            );
        }

        installSystemBarsRevealListener();
        // Téléphone, tablette et Android TV démarrent tous en plein écran bord à bord.
        // L'orientation reste libre sur mobile ; seule Android TV est forcée en paysage.
        setImmersiveMode(true);
    }

    private boolean isAndroidTV() {
        if (getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true;
        UiModeManager uiModeManager = (UiModeManager) getSystemService(UI_MODE_SERVICE);
        if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        // Some Android HDMI boxes omit Leanback while exposing a D-pad and no touchscreen.
        return !getPackageManager().hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
    }

    public boolean isWarisatAndroidTV() {
        return isAndroidTV();
    }

    public boolean isWarisatLowMemoryTV() {
        if (!isAndroidTV()) return false;
        ActivityManager manager = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
        if (manager == null) return false;
        ActivityManager.MemoryInfo memoryInfo = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memoryInfo);
        long totalRamMb = memoryInfo.totalMem / (1024L * 1024L);
        int appMemoryClassMb = manager.getMemoryClass();
        boolean lowRamDevice = Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT && manager.isLowRamDevice();
        return lowRamDevice || (totalRamMb > 0 && totalRamMb <= 2048) || appMemoryClassMb <= 192;
    }

    private JSObject getRuntimeProfile() {
        ActivityManager manager = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo memoryInfo = new ActivityManager.MemoryInfo();
        if (manager != null) manager.getMemoryInfo(memoryInfo);
        long totalRamMb = memoryInfo.totalMem / (1024L * 1024L);
        long availableRamMb = memoryInfo.availMem / (1024L * 1024L);
        int appMemoryClassMb = manager != null ? manager.getMemoryClass() : 0;
        boolean lowRamDevice = manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT && manager.isLowRamDevice();
        boolean isTv = isAndroidTV();
        boolean lowMemoryTv = isTv && (lowRamDevice || (totalRamMb > 0 && totalRamMb <= 2048) || appMemoryClassMb <= 192);
        boolean criticalMemory = isTv && (memoryInfo.lowMemory || (availableRamMb > 0 && availableRamMb <= 96));
        String memoryPressure = criticalMemory ? "critical" : (lowMemoryTv ? "constrained" : "normal");
        JSObject profile = new JSObject();
        profile.put("isTV", isTv);
        profile.put("lowMemoryTV", lowMemoryTv);
        profile.put("totalRamMb", totalRamMb);
        profile.put("availableRamMb", availableRamMb);
        profile.put("appMemoryClassMb", appMemoryClassMb);
        profile.put("lowRamDevice", lowRamDevice);
        profile.put("memoryLow", memoryInfo.lowMemory);
        profile.put("memoryPressure", memoryPressure);
        profile.put("apiLevel", Build.VERSION.SDK_INT);
        return profile;
    }

    private final class WarisatNativeUI {
        @JavascriptInterface
        public boolean isAndroidTV() {
            return MainActivity.this.isAndroidTV();
        }

        @JavascriptInterface
        public String getRuntimeProfile() {
            return MainActivity.this.getRuntimeProfile().toString();
        }

        @JavascriptInterface
        public void setImmersive(boolean enabled) {
            runOnUiThread(() -> setImmersiveMode(enabled));
        }

        @JavascriptInterface
        public void setOrientation(String orientation) {
            runOnUiThread(() -> {
                if (MainActivity.this.isAndroidTV()) {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
                } else if ("landscape".equalsIgnoreCase(orientation)) {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                } else {
                    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
                }
            });
        }
    }

    private final class WarisatNativeMedia {
        @JavascriptInterface
        public void play(String url, String title, boolean allowHttp, String referer) {
            if (warisatVlcPlayer != null) warisatVlcPlayer.play(url, title, allowHttp, referer);
        }

        @JavascriptInterface
        public void pause() {
            if (warisatVlcPlayer != null) warisatVlcPlayer.pause();
        }

        @JavascriptInterface
        public void resume() {
            if (warisatVlcPlayer != null) warisatVlcPlayer.resume();
        }

        @JavascriptInterface
        public void seekTo(double positionMs) {
            if (warisatVlcPlayer != null) warisatVlcPlayer.seekTo((long) positionMs);
        }

        @JavascriptInterface
        public void setVolume(float volume) {
            if (warisatVlcPlayer != null) warisatVlcPlayer.setVolume(volume);
        }

        @JavascriptInterface
        public void setDisplaySettings(String aspectRatio, int maxWidth, int maxHeight) {
            if (warisatVlcPlayer != null) {
                warisatVlcPlayer.setDisplaySettings(aspectRatio, maxWidth, maxHeight);
            }
        }

        @JavascriptInterface
        public void close() {
            if (warisatVlcPlayer != null) warisatVlcPlayer.close();
        }
    }

    public void setWarisatImmersiveMode(boolean enabled) {
        setImmersiveMode(enabled);
    }

    private void setImmersiveMode(boolean enabled) {
        immersiveRequested = enabled;
        barsRevealEventSent = false;

        // L'orientation mobile est pilotée séparément selon l'état de connexion.
        // Le mode immersif ne doit pas annuler le paysage après authentification.
        if (isAndroidTV()) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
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
        return dispatchWarisatRemoteKey(key, null);
    }

    private boolean dispatchWarisatRemoteKey(String key, KeyEvent event) {
        Bridge bridge = getBridge();
        if (bridge == null) return false;
        JSObject payload = new JSObject();
        payload.put("key", key);
        payload.put("action", event != null && event.getAction() == KeyEvent.ACTION_UP ? "up" : "down");
        payload.put("repeatCount", event != null ? event.getRepeatCount() : 0);
        payload.put("longPress", event != null && event.isLongPress());
        bridge.triggerJSEvent("warisatRemoteKey", "window", payload.toString());
        return true;
    }

    private String getWarisatRemoteKey(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
                return "Escape";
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

    private boolean isWarisatDpadNavigationKey(int keyCode) {
        return keyCode == KeyEvent.KEYCODE_DPAD_UP ||
            keyCode == KeyEvent.KEYCODE_DPAD_DOWN ||
            keyCode == KeyEvent.KEYCODE_DPAD_LEFT ||
            keyCode == KeyEvent.KEYCODE_DPAD_RIGHT ||
            keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
            keyCode == KeyEvent.KEYCODE_ENTER ||
            keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        // Keep the app interface mouse-only, but route media/transport keys to the
        // native player before globally suppressing D-pad navigation.
        if (warisatVlcPlayer != null && warisatVlcPlayer.isVisible()) {
            if (warisatVlcPlayer.dispatchKeyEvent(event)) return true;
            if (getWarisatRemoteKey(event.getKeyCode()) != null) return true;
        }
        if (isAndroidTV() && isWarisatDpadNavigationKey(event.getKeyCode())) return true;

        String key = getWarisatRemoteKey(event.getKeyCode());
        if (isAndroidTV() && key != null &&
            (event.getAction() == KeyEvent.ACTION_DOWN || event.getAction() == KeyEvent.ACTION_UP)) {
            dispatchWarisatRemoteKey(key, event);
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (warisatVlcPlayer != null && warisatVlcPlayer.isVisible()) {
            warisatVlcPlayer.close();
            return;
        }
        if (!dispatchWarisatRemoteKey("Escape")) {
            super.onBackPressed();
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (isWarisatLowMemoryTV() && level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && warisatVlcPlayer != null) {
            warisatVlcPlayer.trimMemory();
        }
    }

    @Override
    public void onDestroy() {
        if (warisatVlcPlayer != null) warisatVlcPlayer.release();
        super.onDestroy();
    }
}
// WARISAT_IMMERSIVE_V1
// WARISAT_LIBVLC_V1
`;

if (!currentSource.includes('WARISAT_LIBVLC_V1')) {
    fs.writeFileSync(activityPath, activitySource, 'utf8');
}

// Keep the host Bridge WebView policy correct when rerunning over an existing Android project.
let verifiedActivitySource = fs.readFileSync(activityPath, 'utf8');
const hostMixedContentSetting = '            hostWebSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);';
if (!verifiedActivitySource.includes(hostMixedContentSetting)) {
    const hostSettingsAnchor = '            WebSettings hostWebSettings = getBridge().getWebView().getSettings();';
    if (!verifiedActivitySource.includes(hostSettingsAnchor)) {
        throw new Error('Réglage mixed-content du WebView hôte introuvable.');
    }
    verifiedActivitySource = verifiedActivitySource.replace(
        hostSettingsAnchor,
        hostSettingsAnchor + String.fromCharCode(10) + hostMixedContentSetting
    );
    fs.writeFileSync(activityPath, verifiedActivitySource, 'utf8');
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
const permissions = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />'
];
for (const permission of permissions) {
    const permissionName = permission.match(/android:name="([^"]+)"/)[1];
    if (!manifest.includes(permissionName)) {
        manifest = manifest.replace(/<manifest\b[^>]*>/, match => match + '\n    ' + permission);
    }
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

if (!manifest.includes('WARISAT_AUTH_DEEP_LINK_V1')) {
    let activityStart = -1;
    let activityScan = 0;
    while ((activityScan = manifest.indexOf('<activity', activityScan)) >= 0) {
        const tagEnd = manifest.indexOf('>', activityScan);
        if (tagEnd < 0) break;
        const activityTag = manifest.slice(activityScan, tagEnd + 1);
        if (activityTag.includes('MainActivity')) {
            activityStart = activityScan;
            break;
        }
        activityScan = tagEnd + 1;
    }
    if (activityStart < 0) throw new Error('Activité principale introuvable pour le lien de confirmation WariSat.');
    const activityEnd = manifest.indexOf('</activity>', activityStart);
    if (activityEnd < 0) throw new Error('Fermeture de l’activité principale introuvable.');
    const deepLinkFilter = [
        '        <intent-filter>',
        '            <action android:name="android.intent.action.VIEW" />',
        '            <category android:name="android.intent.category.DEFAULT" />',
        '            <category android:name="android.intent.category.BROWSABLE" />',
        '            <data android:scheme="com.warisat.android" android:host="auth" android:path="/callback" />',
        '        </intent-filter>',
        '        <!-- WARISAT_AUTH_DEEP_LINK_V1 -->',
        ''
    ].join(String.fromCharCode(10));
    manifest = manifest.slice(0, activityEnd) + deepLinkFilter + manifest.slice(activityEnd);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');

const appGradlePath = path.join(root, 'android', 'app', 'build.gradle');
if (!fs.existsSync(appGradlePath)) {
    throw new Error('android/app/build.gradle introuvable : le projet Android doit être généré avec Capacitor avant le patch.');
}
let appGradle = fs.readFileSync(appGradlePath, 'utf8');
// LibVLC is the only native direct-stream engine in the TV build.
const libVlcVersion = '3.7.8';
// Remove stale ExoPlayer dependencies when rebuilding over an older generated Android project.
appGradle = appGradle.replace(/^\s*implementation\s+[\"']androidx\.media3:[^\"']+[\"']\s*;?\r?\n/gm, '');
const libVlcDependency = 'implementation "org.videolan.android:libvlc-all:' + libVlcVersion + '"';
if (!appGradle.includes('org.videolan.android:libvlc-all:')) {
    const dependenciesIndex = appGradle.indexOf('dependencies {');
    if (dependenciesIndex < 0) throw new Error('Bloc dependencies introuvable dans android/app/build.gradle.');
    const insertionPoint = appGradle.indexOf('{', dependenciesIndex) + 1;
    appGradle = appGradle.slice(0, insertionPoint)
        + String.fromCharCode(10) + '    ' + libVlcDependency + appGradle.slice(insertionPoint);
}

// Package only Android ARM ABIs used by televisions and TV boxes.
if (!appGradle.includes('abiFilters')) {
    const defaultConfigIndex = appGradle.indexOf('defaultConfig {');
    if (defaultConfigIndex < 0) throw new Error('Bloc defaultConfig introuvable dans android/app/build.gradle.');
    const insertionPoint = defaultConfigIndex + 'defaultConfig {'.length;
    appGradle = appGradle.slice(0, insertionPoint)
        + String.fromCharCode(10) + "        ndk { abiFilters 'armeabi-v7a', 'arm64-v8a' }"
        + String.fromCharCode(10) + appGradle.slice(insertionPoint);
}
fs.writeFileSync(appGradlePath, appGradle, 'utf8');

const vlcPlayerTemplatePath = path.join(root, 'scripts', 'android', 'WarisatVlcPlayer.java');
if (!fs.existsSync(vlcPlayerTemplatePath)) {
    throw new Error('Template scripts/android/WarisatVlcPlayer.java introuvable.');
}
const playerOutputDirectory = path.join(javaRoot, ...packageName.split('.'));
fs.mkdirSync(playerOutputDirectory, { recursive: true });
const vlcPlayerSource = fs.readFileSync(vlcPlayerTemplatePath, 'utf8').replace('__PACKAGE_NAME__', packageName);
fs.writeFileSync(path.join(playerOutputDirectory, 'WarisatVlcPlayer.java'), vlcPlayerSource, 'utf8');
fs.rmSync(path.join(playerOutputDirectory, 'WarisatMediaPlayer.java'), { force: true });

const inAppBrowserAndroid = path.join(root, 'node_modules', '@capgo', 'capacitor-inappbrowser', 'android');
const inAppBrowserJavaRoot = path.join(inAppBrowserAndroid, 'src', 'main', 'java', 'ee', 'forgr', 'capacitor_inappbrowser');
const inAppBrowserDialogPath = path.join(inAppBrowserJavaRoot, 'WebViewDialog.java');
const inAppBrowserGradlePath = path.join(inAppBrowserAndroid, 'build.gradle');
if (!fs.existsSync(inAppBrowserDialogPath)) {
    throw new Error('Sources Android de @capgo/capacitor-inappbrowser introuvables.');
}

const pluginJavaPackage = 'ee.forgr.capacitor_inappbrowser';
fs.mkdirSync(inAppBrowserJavaRoot, { recursive: true });
for (const templateName of ['WarisatDnsAiPolicy.java', 'WarisatDnsResolver.java', 'WarisatStreamProxy.java']) {
    const templatePath = path.join(root, 'scripts', 'android', templateName);
    if (!fs.existsSync(templatePath)) {
        throw new Error('Template réseau Android introuvable : ' + templateName);
    }
    const source = fs.readFileSync(templatePath, 'utf8').replace('__PACKAGE_NAME__', pluginJavaPackage);
    fs.writeFileSync(path.join(inAppBrowserJavaRoot, templateName), source, 'utf8');
}

const pluginTestRoot = path.join(inAppBrowserAndroid, 'src', 'test', 'java', ...pluginJavaPackage.split('.'));
fs.mkdirSync(pluginTestRoot, { recursive: true });
for (const testName of ['WarisatDnsAiPolicyTest.java', 'WarisatDnsResolverTest.java', 'WarisatNativeAdblockTest.java', 'WarisatStreamProxyTest.java']) {
    const testTemplate = path.join(root, 'scripts', 'android', testName);
    if (!fs.existsSync(testTemplate)) {
        throw new Error('Test Android introuvable : ' + testName);
    }
    fs.copyFileSync(testTemplate, path.join(pluginTestRoot, testName));
}

// The plugin module needs OkHttp for WariSat's DNS-checked HTTP media relay.
let inAppBrowserGradle = fs.readFileSync(inAppBrowserGradlePath, 'utf8');
const okhttpDependency = "    implementation 'com.squareup.okhttp3:okhttp:4.12.0'";

// Remove a misplaced copy left by the previous patcher, which could insert the
// Android library dependency inside buildscript.dependencies (where implementation is invalid).
inAppBrowserGradle = inAppBrowserGradle.replace(
    /^[ \t]*implementation\s+['"]com\.squareup\.okhttp3:okhttp:[^'"]+['"][ \t]*\r?\n/gm,
    ''
);

// Select the unindented, module-level dependencies block. The first dependencies
// block in this Gradle file belongs to buildscript and accepts classpath entries only.
const pluginDependenciesMatch = [...inAppBrowserGradle.matchAll(/^dependencies\s*\{/gm)].pop();
if (!pluginDependenciesMatch) {
    throw new Error('Bloc dependencies principal introuvable dans le module InAppBrowser.');
}
if (!inAppBrowserGradle.includes("com.squareup.okhttp3:okhttp:")) {
    const dependencyInsertionPoint = pluginDependenciesMatch.index + pluginDependenciesMatch[0].length;
    inAppBrowserGradle = inAppBrowserGradle.slice(0, dependencyInsertionPoint)
        + '\n' + okhttpDependency + inAppBrowserGradle.slice(dependencyInsertionPoint);
    fs.writeFileSync(inAppBrowserGradlePath, inAppBrowserGradle, 'utf8');
}

let inAppBrowserDialog = fs.readFileSync(inAppBrowserDialogPath, 'utf8');
 
// The WebView's shouldInterceptRequest callback runs on a worker thread.
// Keep the current document URL in a volatile field updated by UI-thread
// WebViewClient callbacks; never call view.getUrl() from request interception.
if (!inAppBrowserDialog.includes('WARISAT_REQUEST_INITIATOR_CACHE_V1')) {
    const fieldAnchor = '    private static final long HOST_WEBVIEW_INSET_RETRY_DELAY_MS = 160L;';
    if (!inAppBrowserDialog.includes(fieldAnchor)) {
        throw new Error('Point d’insertion du contexte de page WebView introuvable.');
    }
    inAppBrowserDialog = inAppBrowserDialog.replace(
        fieldAnchor,
        fieldAnchor + String.fromCharCode(10, 10)
            + '    private volatile String warisatRequestInitiatorUrl = "";'
            + String.fromCharCode(10) + '    // WARISAT_REQUEST_INITIATOR_CACHE_V1'
    );
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Capture cross-document navigations on the WebView main thread.
if (!inAppBrowserDialog.includes('WARISAT_REQUEST_INITIATOR_PAGE_START_V1')) {
    const pageStartedMethod = 'public void onPageStarted(WebView view, String url, Bitmap favicon) {';
    const pageStartedIndex = inAppBrowserDialog.indexOf(pageStartedMethod);
    const superPageStarted = 'super.onPageStarted(view, url, favicon);';
    const superPageStartedIndex = pageStartedIndex < 0 ? -1 : inAppBrowserDialog.indexOf(superPageStarted, pageStartedIndex);
    if (pageStartedIndex < 0 || superPageStartedIndex < 0) {
        throw new Error('Callback onPageStarted introuvable pour mémoriser la page initiatrice.');
    }
    const insertAt = superPageStartedIndex + superPageStarted.length;
    const capture = [
        '',
        '                    // Re-apply the mixed-content policy on the UI thread before page subresources start.',
        '                    if (view != null) {',
        '                        view.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);',
        '                    }',
        '                    if (view == _webView && url != null && (url.startsWith("http://") || url.startsWith("https://"))) {',
        '                        warisatRequestInitiatorUrl = url;',
        '                    }',
        '                    // WARISAT_REQUEST_INITIATOR_PAGE_START_V1'
    ].join(String.fromCharCode(10));
    inAppBrowserDialog = inAppBrowserDialog.slice(0, insertAt) + capture + inAppBrowserDialog.slice(insertAt);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Keep the context current for SPA history changes as well.
if (!inAppBrowserDialog.includes('WARISAT_REQUEST_INITIATOR_HISTORY_V1')) {
    const historyMethod = 'public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {';
    const historyIndex = inAppBrowserDialog.indexOf(historyMethod);
    if (historyIndex < 0) {
        throw new Error('Callback doUpdateVisitedHistory introuvable pour actualiser la page initiatrice.');
    }
    const insertAt = historyIndex + historyMethod.length;
    const capture = [
        '',
        '                    if (view == _webView && url != null && (url.startsWith("http://") || url.startsWith("https://"))) {',
        '                        warisatRequestInitiatorUrl = url;',
        '                    }',
        '                    // WARISAT_REQUEST_INITIATOR_HISTORY_V1'
    ].join(String.fromCharCode(10));
    inAppBrowserDialog = inAppBrowserDialog.slice(0, insertAt) + capture + inAppBrowserDialog.slice(insertAt);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}


// shouldInterceptRequest runs on a WebView background thread. Calling view.getUrl()
// from that callback terminates the whole Android process on strict WebView builds.
// Migrate both old Brave hooks to the thread-safe request-only API.
const unsafeWebViewUrlLookup = 'WarisatNativeAdblock.shouldBlockRequest(request, view.getUrl())';
if (inAppBrowserDialog.includes(unsafeWebViewUrlLookup)) {
    inAppBrowserDialog = inAppBrowserDialog.replaceAll(
        unsafeWebViewUrlLookup,
        'WarisatNativeAdblock.shouldBlockRequest(request)'
    );
    inAppBrowserDialog = inAppBrowserDialog.replace(
        'WARISAT_BRAVE_DIRECT_FILTER_V2',
        'WARISAT_BRAVE_DIRECT_FILTER_V3'
    );
    inAppBrowserDialog = inAppBrowserDialog.replace(
        'WARISAT_BRAVE_NAVIGATION_FILTER_V1',
        'WARISAT_BRAVE_NAVIGATION_FILTER_V2'
    );
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

if (!inAppBrowserDialog.includes('WARISAT_STREAMPROXY_WEBVIEW_HOOK_V1')) {
    const mediaHookAnchor = '                    if (shouldUseNativeProxy()) {';
    if (!inAppBrowserDialog.includes(mediaHookAnchor)) {
        throw new Error('Point d’insertion du proxy média WebView introuvable dans shouldInterceptRequest.');
    }
    const mediaHook = [
        '                    // Media playback uses streamProxy; other requests stay native unless Android DNS fails.',
        '                    if (shouldBypassWarisatMediaProxy(request)) {',
        '                        WebResourceResponse streamProxyResponse = WarisatStreamProxy.getInstance(view.getContext()).interceptMediaRequest(request);',
        '                        if (streamProxyResponse != null) return streamProxyResponse;',
        '                    }',
        '                    // WARISAT_STREAMPROXY_WEBVIEW_HOOK_V1',
        ''
    ].join('\n');
    inAppBrowserDialog = inAppBrowserDialog.replace(mediaHookAnchor, mediaHook + mediaHookAnchor);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Migrate older builds: V1 was injected without the page initiator URL.
const legacyDirectFilter = [
    '                    // Brave vérifie la requête directement en JNI : le WebView conserve son réseau,',
    '                    // son DNS Android, ses cookies, son cache, TLS et ses redirections natifs.',
    '                    if (WarisatNativeAdblock.shouldBlockRequest(request)) return createCanceledResponse();',
    '                    // WARISAT_BRAVE_DIRECT_FILTER_V1',
    ''
].join(String.fromCharCode(10));
if (inAppBrowserDialog.includes(legacyDirectFilter)) {
    inAppBrowserDialog = inAppBrowserDialog.replace(legacyDirectFilter, '');
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Upgrade previously injected source-less Brave calls to use the cached page
// initiator. This preserves third-party rule context without touching WebView
// methods from the shouldInterceptRequest worker thread.
const sourceLessBraveCall = 'WarisatNativeAdblock.shouldBlockRequest(request)';
if (inAppBrowserDialog.includes(sourceLessBraveCall)) {
    inAppBrowserDialog = inAppBrowserDialog.replaceAll(
        sourceLessBraveCall,
        'WarisatNativeAdblock.shouldBlockRequest(request, warisatRequestInitiatorUrl, view.getContext())'
    );
}
inAppBrowserDialog = inAppBrowserDialog.replace(
    'WARISAT_BRAVE_DIRECT_FILTER_V3',
    'WARISAT_BRAVE_DIRECT_FILTER_V5'
);
inAppBrowserDialog = inAppBrowserDialog.replace(
    'WARISAT_BRAVE_NAVIGATION_FILTER_V2',
    'WARISAT_BRAVE_NAVIGATION_FILTER_V4'
);
fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');

if (!inAppBrowserDialog.includes('WARISAT_BRAVE_DIRECT_FILTER_V5')) {
    const requestAnchor = '                    // Media playback uses streamProxy; other requests stay native unless Android DNS fails.';
    if (!inAppBrowserDialog.includes(requestAnchor)) {
        throw new Error('Point d’insertion du filtrage Brave natif introuvable avant le proxy média.');
    }
    const directFilter = [
        '                    // Brave analyse toutes les requêtes du WebView, indépendamment du proxy natif global.',
        '                    if (WarisatNativeAdblock.shouldBlockRequest(request, warisatRequestInitiatorUrl, view.getContext())) {',
        '                        Log.i("WarisatAdblock", "Requête bloquée : " + request.getUrl());',
        '                        return createCanceledResponse();',
        '                    }',
        '                    // WARISAT_BRAVE_DIRECT_FILTER_V5',
        ''
    ].join(String.fromCharCode(10));
    inAppBrowserDialog = inAppBrowserDialog.replace(requestAnchor, directFilter + requestAnchor);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Also check top-level navigations so script- and redirect-driven ad landings are stopped before display.
if (!inAppBrowserDialog.includes('WARISAT_BRAVE_NAVIGATION_FILTER_V4')) {
    const navigationMethod = 'public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {';
    const methodStart = inAppBrowserDialog.indexOf(navigationMethod);
    const urlStatement = 'String url = request.getUrl().toString();';
    const urlIndex = methodStart < 0 ? -1 : inAppBrowserDialog.indexOf(urlStatement, methodStart);
    if (methodStart < 0 || urlIndex < 0) {
        throw new Error('Point d’insertion du filtrage Brave des navigations introuvable.');
    }
    const lineEnd = inAppBrowserDialog.indexOf(String.fromCharCode(10), urlIndex);
    const insertionPoint = lineEnd < 0 ? urlIndex + urlStatement.length : lineEnd;
    const navigationFilter = [
        '',
        '                     if (request.isForMainFrame() && WarisatNativeAdblock.shouldBlockRequest(request, warisatRequestInitiatorUrl, view.getContext())) {',
        '                         Log.i("WarisatAdblock", "Navigation publicitaire bloquée : " + url);',
        '                         stopReloadGesture();',
        '                         return true;',
        '                     }',
        '                     // WARISAT_BRAVE_NAVIGATION_FILTER_V4'
    ].join(String.fromCharCode(10));
    inAppBrowserDialog = inAppBrowserDialog.slice(0, insertionPoint) + navigationFilter + inAppBrowserDialog.slice(insertionPoint);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

inAppBrowserDialog = fs.readFileSync(inAppBrowserDialogPath, 'utf8');
if (!inAppBrowserDialog.includes('WARISAT_DNS_FALLBACK_WEBVIEW_HOOK_V1')) {
    const dnsFallbackAnchor = '                    // Media playback uses streamProxy; other requests stay native unless Android DNS fails.';
    if (!inAppBrowserDialog.includes(dnsFallbackAnchor)) {
        throw new Error('Point d’insertion du secours DNS WebView introuvable.');
    }
    const dnsFallbackHook = [
        '                    // Main-frame GET/HEAD and unresolved resources use WariSat DNS.',
        '                    if (!shouldBypassWarisatMediaProxy(request)) {',
        '                        WebResourceResponse dnsFallbackResponse = WarisatStreamProxy.getInstance(view.getContext()).interceptDnsFallbackRequest(request);',
        '                        if (dnsFallbackResponse != null) return dnsFallbackResponse;',
        '                    }',
        '                    // WARISAT_DNS_FALLBACK_WEBVIEW_HOOK_V1',
        ''
    ].join(String.fromCharCode(10));
    inAppBrowserDialog = inAppBrowserDialog.replace(dnsFallbackAnchor, dnsFallbackHook + dnsFallbackAnchor);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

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
        '        String mediaExtensions = ".m3u8 .mpd .mp4 .m4v .m4s .ts .mts .cmfv .cmfa .aac .m4a .mp3 .ogg .oga .wav .webm .mkv .mov .avi .flv .mpg .mpeg .vob .key .aes";',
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
    ].join('\n');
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
        _webView.setInitialScale(0);
        _webView.getSettings().setTextZoom(100);
        _webView.getSettings().setSupportZoom(false);
        _webView.getSettings().setBuiltInZoomControls(false);
        _webView.getSettings().setDisplayZoomControls(false);
        // Explicitly allow every mixed-content type (HTTP scripts, frames, images and media on HTTPS pages).
        _webView.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        // WARISAT_VIEWPORT_MIXED_V1`);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
}

// Enforce ALWAYS_ALLOW even when this script is rerun over previously patched node_modules.
const compatibilityMixedContentSetting = '_webView.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);';
const mixedContentSetting = '_webView.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);';
if (inAppBrowserDialog.includes(compatibilityMixedContentSetting)) {
    // Replace the older compatibility mode instead of leaving it after ALWAYS_ALLOW.
    inAppBrowserDialog = inAppBrowserDialog.replace(compatibilityMixedContentSetting, mixedContentSetting);
    fs.writeFileSync(inAppBrowserDialogPath, inAppBrowserDialog, 'utf8');
} else if (!inAppBrowserDialog.includes(mixedContentSetting)) {
    const mixedContentAnchor = '_webView.getSettings().setUseWideViewPort(true);';
    if (!inAppBrowserDialog.includes(mixedContentAnchor)) {
        throw new Error('Réglage mixed-content du WebView InAppBrowser introuvable.');
    }
    inAppBrowserDialog = inAppBrowserDialog.replace(
        mixedContentAnchor,
        mixedContentAnchor + String.fromCharCode(10) + '        ' + mixedContentSetting
    );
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

console.log('MainActivity configurée : connexion mobile en portrait, session mobile en paysage et Android TV toujours en paysage.');