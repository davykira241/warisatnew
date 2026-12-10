const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const crate = path.join(root, 'brave-adblock-android', 'Cargo.toml');
const output = path.join(root, 'brave-adblock-android', 'jniLibs');

if (!fs.existsSync(crate)) {
    throw new Error('Crate Rust natif Brave Android introuvable.');
}
if (!process.env.ANDROID_NDK_HOME && !process.env.ANDROID_NDK_ROOT) {
    console.warn('[WariSat] ANDROID_NDK_HOME non défini ; cargo-ndk tentera de détecter le NDK installé.');
}

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const args = [
    'ndk',
    '-t', 'arm64-v8a',
    '-t', 'armeabi-v7a',
    '-t', 'x86_64',
    '-o', output,
    'build',
    '--release',
    '--locked',
    '--manifest-path', crate
];

const result = spawnSync('cargo', args, {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32'
});

if (result.error) throw result.error;
if (result.status !== 0) {
    throw new Error('Compilation native Brave Android échouée (cargo ndk, code ' + result.status + ').');
}

for (const abi of ['arm64-v8a', 'armeabi-v7a', 'x86_64']) {
    const library = path.join(output, abi, 'libwarisat_brave_adblock.so');
    if (!fs.existsSync(library)) {
        throw new Error('Bibliothèque Brave absente pour ABI ' + abi + '.');
    }
}

console.log('Moteur Brave adblock-rust compilé en bibliothèques Android natives JNI.');
