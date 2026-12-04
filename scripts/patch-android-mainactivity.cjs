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
const packageMatch = currentSource.match(/^package\\s+([\\w.]+);/m);
if (!packageMatch) throw new Error('Déclaration package introuvable dans MainActivity.java.');

const packageName = packageMatch[1];
const activitySource = [
    'package ' + packageName + ';',
    '',
    'import android.content.pm.ActivityInfo;',
    'import android.content.pm.PackageManager;',
    'import android.os.Bundle;',
    'import android.view.KeyEvent;',
    'import android.view.View;',
    '',
    'import com.getcapacitor.Bridge;',
    'import com.getcapacitor.BridgeActivity;',
    'import com.getcapacitor.JSObject;',
    '',
    'public class MainActivity extends BridgeActivity {',
    '    @Override',
    '    protected void onCreate(Bundle savedInstanceState) {',
    '        super.onCreate(savedInstanceState);',
    '        applyAndroidTVMode();',
    '    }',
    '',
    '    private boolean isAndroidTV() {',
    '        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);',
    '    }',
    '',
    '    private void applyAndroidTVMode() {',
    '        if (!isAndroidTV()) return;',
    '        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);',
    '        hideSystemBars();',
    '    }',
    '',
    '    private void hideSystemBars() {',
    '        getWindow().getDecorView().setSystemUiVisibility(',
    '            View.SYSTEM_UI_FLAG_FULLSCREEN',
    '                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION',
    '                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY',
    '                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE',
    '                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION',
    '                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN',
    '        );',
    '    }',
    '',
    '    @Override',
    '    public void onWindowFocusChanged(boolean hasFocus) {',
    '        super.onWindowFocusChanged(hasFocus);',
    '        if (hasFocus) applyAndroidTVMode();',
    '    }',
    '',
    '    private boolean dispatchWarisatRemoteKey(String key) {',
    '        Bridge bridge = getBridge();',
    '        if (bridge == null) return false;',
    '        JSObject payload = new JSObject();',
    '        payload.put("key", key);',
    '        bridge.triggerJSEvent("warisatRemoteKey", "window", payload.toString());',
    '        return true;',
    '    }',
    '',
    '    private String getWarisatRemoteKey(int keyCode) {',
    '        switch (keyCode) {',
    '            case KeyEvent.KEYCODE_BACK:',
    '            case KeyEvent.KEYCODE_ESCAPE:',
    '                return "Escape";',
    '            case KeyEvent.KEYCODE_DPAD_UP:',
    '                return "ArrowUp";',
    '            case KeyEvent.KEYCODE_DPAD_DOWN:',
    '                return "ArrowDown";',
    '            case KeyEvent.KEYCODE_DPAD_LEFT:',
    '                return "ArrowLeft";',
    '            case KeyEvent.KEYCODE_DPAD_RIGHT:',
    '                return "ArrowRight";',
    '            case KeyEvent.KEYCODE_DPAD_CENTER:',
    '            case KeyEvent.KEYCODE_ENTER:',
    '            case KeyEvent.KEYCODE_NUMPAD_ENTER:',
    '                return "Enter";',
    '            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:',
    '                return "MediaPlayPause";',
    '            case KeyEvent.KEYCODE_MEDIA_PLAY:',
    '                return "MediaPlay";',
    '            case KeyEvent.KEYCODE_MEDIA_PAUSE:',
    '                return "MediaPause";',
    '            case KeyEvent.KEYCODE_MEDIA_STOP:',
    '                return "MediaStop";',
    '            case KeyEvent.KEYCODE_MEDIA_NEXT:',
    '                return "MediaNextTrack";',
    '            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:',
    '                return "MediaPreviousTrack";',
    '            default:',
    '                return null;',
    '        }',
    '    }',
    '',
    '    @Override',
    '    public boolean dispatchKeyEvent(KeyEvent event) {',
    '        if (event.getAction() == KeyEvent.ACTION_DOWN) {',
    '            String key = getWarisatRemoteKey(event.getKeyCode());',
    '            if (key != null && dispatchWarisatRemoteKey(key)) return true;',
    '        }',
    '        return super.dispatchKeyEvent(event);',
    '    }',
    '',
    '    @Override',
    '    @SuppressWarnings("deprecation")',
    '    public void onBackPressed() {',
    '        if (!dispatchWarisatRemoteKey("Escape")) {',
    '            super.onBackPressed();',
    '        }',
    '    }',
    '}',
    '// WARISAT_DPAD_V2'
].join('\\n');

if (!currentSource.includes('WARISAT_DPAD_V2')) {
    fs.writeFileSync(activityPath, activitySource, 'utf8');
}

if (!fs.existsSync(manifestPath)) {
    throw new Error('AndroidManifest.xml introuvable.');
}
let manifest = fs.readFileSync(manifestPath, 'utf8');
const features = [
    '<uses-feature android:name="android.software.leanback" android:required="false" />',
    '<uses-feature android:name="android.hardware.touchscreen" android:required="false" />'
];
for (const feature of features) {
    const featureName = feature.match(/android:name="([^"]+)"/)[1];
    if (!manifest.includes(featureName)) {
        manifest = manifest.replace(/(<application\\b)/, `${feature}\\n    $1`);
    }
}

const launcherCategory = '<category android:name="android.intent.category.LAUNCHER" />';
const leanbackCategory = '<category android:name="android.intent.category.LEANBACK_LAUNCHER" />';
if (!manifest.includes(leanbackCategory)) {
    if (!manifest.includes(launcherCategory)) {
        throw new Error('Intent filter LAUNCHER introuvable dans AndroidManifest.xml.');
    }
    manifest = manifest.replace(launcherCategory, `${launcherCategory}\\n                ${leanbackCategory}`);
}

fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('MainActivity configurée : télécommandes D-pad, boutons médias et lanceur Android TV.');
