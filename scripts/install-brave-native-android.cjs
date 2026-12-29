const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const androidRoot = path.join(root, 'android');
const javaRoot = path.join(androidRoot, 'app', 'src', 'main', 'java');
const templatePath = path.join(root, 'scripts', 'android', 'WarisatNativeAdblock.java');
const nativeLibraries = path.join(root, 'dist-mobile', 'jniLibs');
const outputLibraries = path.join(androidRoot, 'app', 'src', 'main', 'jniLibs');
const EXPECTED_PACKAGE = 'com.warisat.android';
const PLUGIN_PACKAGE = 'ee.forgr.capacitor_inappbrowser';

function findFiles(directory, filename, results = []) {
    if (!fs.existsSync(directory)) return results;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) findFiles(fullPath, filename, results);
        else if (entry.isFile() && entry.name === filename) results.push(fullPath);
    }
    return results;
}

function copyDirectory(source, destination) {
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
        throw new Error('Bibliothèques JNI Brave introuvables : ' + source);
    }
    fs.rmSync(destination, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true });
}

function main() {
    const activities = findFiles(javaRoot, 'MainActivity.java');
    if (activities.length !== 1) {
        throw new Error('MainActivity.java introuvable ou ambiguë (' + activities.length + ' trouvés).');
    }
    if (!fs.existsSync(templatePath)) {
        throw new Error('Template WarisatNativeAdblock.java introuvable.');
    }

    const activityPath = activities[0];
    let source = fs.readFileSync(activityPath, 'utf8');
    const packageMatch = source.match(/^package\s+([\w.]+);/m);
    if (!packageMatch) throw new Error('Package Android introuvable dans MainActivity.java.');
    const packageName = packageMatch[1];
    if (packageName !== EXPECTED_PACKAGE) {
        throw new Error('Package Android inattendu pour les symboles JNI Brave : ' + packageName);
    }

    if (!source.includes('WARISAT_BRAVE_NATIVE_V1')) {
        const field = '    private WarisatVlcPlayer warisatVlcPlayer;';
        if (!source.includes(field)) throw new Error('Champ WarisatVlcPlayer introuvable dans MainActivity.java.');
        source = source.replace(field, field + '\n    private ee.forgr.capacitor_inappbrowser.WarisatNativeAdblock warisatNativeAdblock;');

        const mediaBridge = `            getBridge().getWebView().addJavascriptInterface(
                new WarisatNativeMedia(),
                "WarisatNativeMedia"
            );`;
        if (!source.includes(mediaBridge)) {
            throw new Error('Point d’insertion du pont JavaScript natif introuvable dans MainActivity.java.');
        }
        source = source.replace(mediaBridge, mediaBridge + `

            warisatNativeAdblock = new ee.forgr.capacitor_inappbrowser.WarisatNativeAdblock();
            getBridge().getWebView().addJavascriptInterface(
                warisatNativeAdblock,
                "WarisatNativeAdblock"
            );`);

        const releaseCall = '        if (warisatVlcPlayer != null) warisatVlcPlayer.release();';
        if (!source.includes(releaseCall)) throw new Error('Point de libération des ressources MainActivity introuvable.');
        source = source.replace(
            releaseCall,
            releaseCall + '\n        if (warisatNativeAdblock != null) warisatNativeAdblock.close();'
        );
        source += '\n// WARISAT_BRAVE_NATIVE_V1\n';
        fs.writeFileSync(activityPath, source, 'utf8');
    }

    // The JNI bridge lives in the InAppBrowser Android library module so
    // WebViewDialog can call it directly without a circular app-module dependency.
    const pluginJavaRoot = path.join(
        root,
        'node_modules',
        '@capgo',
        'capacitor-inappbrowser',
        'android',
        'src',
        'main',
        'java',
        ...PLUGIN_PACKAGE.split('.')
    );
    fs.mkdirSync(pluginJavaRoot, { recursive: true });
    const javaTemplate = fs.readFileSync(templatePath, 'utf8');
    fs.writeFileSync(
        path.join(pluginJavaRoot, 'WarisatNativeAdblock.java'),
        javaTemplate.replace('__PACKAGE_NAME__', PLUGIN_PACKAGE),
        'utf8'
    );

    // The InAppBrowser owns a separate WebView from the Capacitor host WebView.
    // Install the native filter in its request interception hook as well.
    const webViewDialogPath = path.join(pluginJavaRoot, 'WebViewDialog.java');
    if (!fs.existsSync(webViewDialogPath)) {
        throw new Error('WebViewDialog.java introuvable dans @capgo/capacitor-inappbrowser.');
    }
    const {
        patchWebViewDialog,
        WEBVIEW_HOOK_MARKER
    } = require('./android/patch-brave-inappbrowser.cjs');
    const webViewDialogSource = fs.readFileSync(webViewDialogPath, 'utf8');
    const patchedWebViewDialog = patchWebViewDialog(webViewDialogSource);
    if (patchedWebViewDialog !== webViewDialogSource) {
        fs.writeFileSync(webViewDialogPath, patchedWebViewDialog, 'utf8');
    }
    if (!fs.readFileSync(webViewDialogPath, 'utf8').includes(WEBVIEW_HOOK_MARKER)) {
        throw new Error('Le filtre Brave natif n’a pas été injecté dans WebViewDialog.java.');
    }

    copyDirectory(nativeLibraries, outputLibraries);
    for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86_64']) {
        const library = path.join(outputLibraries, abi, 'libwarisat_brave_adblock.so');
        if (!fs.existsSync(library)) throw new Error('Bibliothèque JNI manquante pour ' + abi + '.');
    }

    console.log('Pont JNI Brave installé dans MainActivity et bibliothèques natives copiées pour 3 ABI.');
}

main();
