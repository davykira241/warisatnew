const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const gradlePath = path.join(root, 'android', 'app', 'build.gradle');
const localConfigPath = path.join(root, '.warisat-android-beta-signing.json');
const MARKER = '// WARISAT_BETA_STABLE_DEBUG_SIGNING_V1';

function readCredentials() {
    let localConfig = {};
    if (fs.existsSync(localConfigPath)) {
        try {
            localConfig = JSON.parse(fs.readFileSync(localConfigPath, 'utf8'));
        } catch (error) {
            throw new Error('Le fichier local .warisat-android-beta-signing.json est invalide (JSON).');
        }
    }

    const credentials = {
        keystorePath: process.env.WARISAT_ANDROID_BETA_KEYSTORE_PATH || localConfig.keystorePath,
        storePassword: process.env.WARISAT_ANDROID_BETA_STORE_PASSWORD || localConfig.storePassword,
        keyAlias: process.env.WARISAT_ANDROID_BETA_KEY_ALIAS || localConfig.keyAlias,
        keyPassword: process.env.WARISAT_ANDROID_BETA_KEY_PASSWORD || localConfig.keyPassword
    };

    const present = Object.values(credentials).filter(value => value !== undefined && value !== null && String(value).length > 0).length;
    if (present === 0) return null;
    if (present !== 4) {
        throw new Error('Configuration de signature Beta incomplète : quatre valeurs sont obligatoires.');
    }

    credentials.keystorePath = path.resolve(root, credentials.keystorePath);
    if (!fs.existsSync(credentials.keystorePath) || !fs.statSync(credentials.keystorePath).isFile()) {
        throw new Error('Le fichier de clé Beta indiqué est introuvable.');
    }
    return credentials;
}

function configureGradle(source) {
    if (source.includes(MARKER)) return source;

    const matches = [...source.matchAll(/^(\s*)buildTypes\s*\{/gm)];
    if (matches.length !== 1) {
        throw new Error(`Bloc buildTypes introuvable ou ambigu dans ${gradlePath} (${matches.length}).`);
    }

    const match = matches[0];
    const indent = match[1];
    const anchorIndex = match.index;
    const anchor = match[0];
    const afterAnchor = source.slice(anchorIndex + anchor.length);

    // Capacitor 8.6.x generates a release block but no explicit debug block.
    // Fail safely if that template changes instead of creating conflicting Gradle DSL.
    if (!/^\s*release\s*\{/m.test(afterAnchor) || /^\s*debug\s*\{/m.test(afterAnchor.split(/^\s*\}/m)[0] || '')) {
        throw new Error('Structure Gradle inattendue : le bloc buildTypes doit contenir release et ne pas déjà contenir debug.');
    }
    if (source.includes('signingConfigs.warisatBeta')) {
        throw new Error('Une configuration de signature Beta existe déjà sans son marqueur de version.');
    }

    const signingBlock = [
        `${indent}signingConfigs {`,
        `${indent}    warisatBeta {`,
        `${indent}        storeFile file(System.getenv('WARISAT_ANDROID_BETA_KEYSTORE_PATH'))`,
        `${indent}        storePassword System.getenv('WARISAT_ANDROID_BETA_STORE_PASSWORD')`,
        `${indent}        keyAlias System.getenv('WARISAT_ANDROID_BETA_KEY_ALIAS')`,
        `${indent}        keyPassword System.getenv('WARISAT_ANDROID_BETA_KEY_PASSWORD')`,
        `${indent}    }`,
        `${indent}}`,
        ''
    ].join('\n');

    const debugBlock = [
        '',
        `${indent}    debug {`,
        `${indent}        signingConfig signingConfigs.warisatBeta`,
        `${indent}    }`,
        `    ${MARKER}`
    ].join('\n');

    return source.slice(0, anchorIndex)
        + signingBlock
        + source.slice(anchorIndex, anchorIndex + anchor.length)
        + debugBlock
        + source.slice(anchorIndex + anchor.length);
}

function main() {
    const credentials = readCredentials();
    if (!credentials) {
        console.warn('Signature Beta persistante non configurée localement : Gradle utilisera sa clé debug habituelle.');
        return;
    }

    if (!fs.existsSync(gradlePath)) {
        throw new Error('android/app/build.gradle introuvable. Exécutez d’abord npx cap sync android.');
    }

    const source = fs.readFileSync(gradlePath, 'utf8');
    const configured = configureGradle(source);
    if (configured !== source) fs.writeFileSync(gradlePath, configured, 'utf8');
    console.log('Signature stable WariSat Beta configurée pour le type de build debug.');
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { configureGradle, readCredentials };
