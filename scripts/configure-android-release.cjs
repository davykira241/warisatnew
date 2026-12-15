const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const packageJson = require(path.join(root, 'package.json'));
const buildGradlePath = path.join(root, 'android', 'app', 'build.gradle');
const keystorePath = path.join(root, 'android', 'app', 'warisat-release.keystore');

function requiredEnv(name) {
    const value = process.env[name];
    if (!value || !value.trim()) {
        throw new Error('Variable d’environnement obligatoire manquante : ' + name);
    }
    return value;
}

function main() {
    const versionMatch = String(packageJson.version).match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!versionMatch) {
        throw new Error('Version Android invalide : ' + packageJson.version);
    }

    const major = Number(versionMatch[1]);
    const minor = Number(versionMatch[2]);
    const patch = Number(versionMatch[3]);
    const versionCode = major * 10000 + minor * 100 + patch;
    if (!Number.isSafeInteger(versionCode) || versionCode < 1) {
        throw new Error('Le versionCode Android calculé est invalide.');
    }

    requiredEnv('ANDROID_KEYSTORE_PASSWORD');
    requiredEnv('ANDROID_KEY_ALIAS');
    requiredEnv('ANDROID_KEY_PASSWORD');

    if (!fs.existsSync(keystorePath)) {
        throw new Error('Keystore Android absent : android/app/warisat-release.keystore');
    }
    if (!fs.existsSync(buildGradlePath)) {
        throw new Error('android/app/build.gradle introuvable. Le projet Capacitor doit d’abord être généré.');
    }

    let source = fs.readFileSync(buildGradlePath, 'utf8');
    if (!source.includes('android {')) throw new Error('Bloc android { introuvable dans build.gradle.');
    if (!/versionCode\s+\d+/.test(source)) throw new Error('Déclaration versionCode introuvable.');
    if (!/versionName\s+['"][^'"]+['"]/.test(source)) throw new Error('Déclaration versionName introuvable.');
    if (!/buildTypes\s*\{\s*release\s*\{/.test(source)) {
        throw new Error('Bloc buildTypes.release introuvable.');
    }

    source = source.replace(/versionCode\s+\d+/, 'versionCode ' + versionCode);
    source = source.replace(/versionName\s+['"][^'"]+['"]/, 'versionName "' + packageJson.version + '"');

    const signingConfig = '\n    signingConfigs {\n' +
        '        release {\n' +
        '            storeFile file("warisat-release.keystore")\n' +
        '            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")\n' +
        '            keyAlias System.getenv("ANDROID_KEY_ALIAS")\n' +
        '            keyPassword System.getenv("ANDROID_KEY_PASSWORD")\n' +
        '        }\n' +
        '    }\n\n';
    if (!source.includes('signingConfigs {')) {
        source = source.replace('android {', 'android {\n' + signingConfig);
    }

    source = source.replace(
        /(buildTypes\s*\{\s*release\s*\{)/,
        '$1\n            signingConfig signingConfigs.release'
    );

    fs.writeFileSync(buildGradlePath, source, 'utf8');
    console.log('Configuration Android signée : WariSat ' + packageJson.version +
        ' (versionCode ' + versionCode + ').');
}

try {
    main();
} catch (error) {
    console.error('Configuration de release Android impossible :', error && error.stack ? error.stack : error);
    process.exitCode = 1;
}
