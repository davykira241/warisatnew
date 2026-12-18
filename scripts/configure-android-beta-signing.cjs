const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const androidRoot = path.join(root, 'android');
const appDirectory = path.join(androidRoot, 'app');
const gradlePath = path.join(appDirectory, 'build.gradle');
const localConfigPath = path.join(root, '.warisat-android-beta-signing.json');
const KEYSTORE_NAME = 'warisat-debug.keystore';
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

    const explicitKeystorePath = process.env.WARISAT_ANDROID_BETA_KEYSTORE_PATH || localConfig.keystorePath;
    const credentials = {
        keystorePath: explicitKeystorePath || path.join(root, KEYSTORE_NAME),
        storePassword: process.env.WARISAT_ANDROID_BETA_STORE_PASSWORD || localConfig.storePassword,
        keyAlias: process.env.WARISAT_ANDROID_BETA_KEY_ALIAS || localConfig.keyAlias,
        keyPassword: process.env.WARISAT_ANDROID_BETA_KEY_PASSWORD || localConfig.keyPassword
    };

    credentials.keystorePath = path.resolve(root, credentials.keystorePath);
    const keystoreExists = fs.existsSync(credentials.keystorePath)
        && fs.statSync(credentials.keystorePath).isFile();
    const suppliedCredentialCount = [
        credentials.storePassword,
        credentials.keyAlias,
        credentials.keyPassword
    ].filter(value => value !== undefined && value !== null && String(value).length > 0).length;

    if (!explicitKeystorePath && !keystoreExists && suppliedCredentialCount === 0) return null;
    if (!keystoreExists) {
        throw new Error('Le fichier warisat-debug.keystore indiqué est introuvable.');
    }
    if (suppliedCredentialCount !== 3) {
        throw new Error('Configuration de signature Beta incomplète : mot de passe du keystore, alias et mot de passe de la clé sont obligatoires.');
    }
    return credentials;
}

function escapeProperty(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

function installLocalSigningFiles(credentials) {
    fs.mkdirSync(appDirectory, { recursive: true });
    const targetKeystore = path.join(appDirectory, KEYSTORE_NAME);
    if (path.resolve(credentials.keystorePath) !== path.resolve(targetKeystore)) {
        fs.copyFileSync(credentials.keystorePath, targetKeystore);
    }

    const properties = [
        'storePassword=' + escapeProperty(credentials.storePassword),
        'keyAlias=' + escapeProperty(credentials.keyAlias),
        'keyPassword=' + escapeProperty(credentials.keyPassword),
        ''
    ].join('\n');
    fs.writeFileSync(path.join(androidRoot, 'warisat-beta-signing.properties'), properties, { encoding: 'utf8', mode: 0o600 });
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
    const firstBuildType = afterAnchor.split(/^\s*\}/m)[0] || '';
    if (!/^\s*release\s*\{/m.test(afterAnchor) || /^\s*debug\s*\{/m.test(firstBuildType)) {
        throw new Error('Structure Gradle inattendue : le bloc buildTypes doit contenir release et ne pas déjà contenir debug.');
    }
    if (source.includes('signingConfigs.warisatBeta')) {
        throw new Error('Une configuration de signature Beta existe déjà sans son marqueur de version.');
    }

    const signingBlock = [
        `${indent}signingConfigs {`,
        `${indent}    warisatBeta {`,
        `${indent}        storeFile = file("${KEYSTORE_NAME}")`,
        `${indent}        storePassword = System.getenv('WARISAT_ANDROID_BETA_STORE_PASSWORD') ?: warisatBetaSigningProperties.getProperty('storePassword')`,
        `${indent}        keyAlias = System.getenv('WARISAT_ANDROID_BETA_KEY_ALIAS') ?: warisatBetaSigningProperties.getProperty('keyAlias')`,
        `${indent}        keyPassword = System.getenv('WARISAT_ANDROID_BETA_KEY_PASSWORD') ?: warisatBetaSigningProperties.getProperty('keyPassword')`,
        `${indent}    }`,
        `${indent}}`,
        ''
    ].join('\n');

    const propertiesBlock = [
        'def warisatBetaSigningProperties = new Properties()',
        'def warisatBetaSigningFile = rootProject.file("warisat-beta-signing.properties")',
        'if (warisatBetaSigningFile.exists()) {',
        '    warisatBetaSigningFile.withInputStream { warisatBetaSigningProperties.load(it) }',
        '}',
        ''
    ].join('\n');

    const debugBlock = [
        '',
        `${indent}    debug {`,
        `${indent}        signingConfig signingConfigs.warisatBeta`,
        `${indent}    }`,
        `    ${MARKER}`
    ].join('\n');

    return propertiesBlock
        + source.slice(0, anchorIndex)
        + signingBlock
        + source.slice(anchorIndex, anchorIndex + anchor.length)
        + debugBlock
        + source.slice(anchorIndex + anchor.length);
}

function main() {
    const credentials = readCredentials();
    if (!credentials) {
        console.warn('Signature Beta persistante non configurée : Gradle utilisera sa clé debug standard.');
        return;
    }

    if (!fs.existsSync(gradlePath)) {
        throw new Error('android/app/build.gradle introuvable. Exécutez d’abord npx cap sync android.');
    }

    installLocalSigningFiles(credentials);
    const source = fs.readFileSync(gradlePath, 'utf8');
    const configured = configureGradle(source);
    if (configured !== source) fs.writeFileSync(gradlePath, configured, 'utf8');
    console.log('Clé WariSat warisat-debug.keystore configurée pour les APK debug ; la signature release reste inchangée.');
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
