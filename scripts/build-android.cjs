const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist-mobile');

function requireFile(relativePath) {
    const absolutePath = path.join(root, relativePath);
    if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
        throw new Error(`Fichier requis manquant : ${relativePath}`);
    }
    return absolutePath;
}

function copyDirectory(sourcePath, destinationPath) {
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
        throw new Error(`Dossier requis manquant : ${path.relative(root, sourcePath)}`);
    }
    fs.cpSync(sourcePath, destinationPath, { recursive: true, force: true });
}

async function main() {
    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(output, { recursive: true });

    fs.copyFileSync(requireFile('index.html'), path.join(output, 'index.html'));
    fs.copyFileSync(requireFile('supabase-config.js'), path.join(output, 'supabase-config.js'));
    copyDirectory(path.join(root, 'image'), path.join(output, 'image'));
    // Low-memory Android TV uses precompiled utility CSS; no Tailwind browser runtime.
    const tailwindCli = path.join(root, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
    if (!fs.existsSync(tailwindCli)) {
        throw new Error('Tailwind CLI introuvable. Installez les dépendances avec npm ci.');
    }
    execFileSync(process.execPath, [
        tailwindCli,
        '--config', path.join(root, 'tailwind.config.cjs'),
        '--input', path.join(root, 'styles', 'tailwind.css'),
        '--output', path.join(output, 'tailwind.css'),
        '--minify'
    ], { cwd: root, stdio: 'inherit' });
    if (!fs.existsSync(path.join(output, 'tailwind.css')) || fs.statSync(path.join(output, 'tailwind.css')).size === 0) {
        throw new Error('La feuille Tailwind compilée est absente ou vide.');
    }

    copyDirectory(
        requireFile('brave-adblock-android/Cargo.toml') && path.join(root, 'brave-adblock-android', 'jniLibs'),
        path.join(output, 'jniLibs')
    );

    await esbuild.build({
        entryPoints: [requireFile('scripts/android-native-browser-entry.js')],
        outfile: path.join(output, 'android-bridge.js'),
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['es2020'],
        minify: true,
        sourcemap: false,
        logLevel: 'info'
    });

    console.log('Assets WariSat Android, bibliothèques natives Brave JNI et pont WebView préparés dans dist-mobile/.');
}

main().catch(error => {
    console.error('Préparation Android impossible :', error?.stack || error?.message || error);
    process.exitCode = 1;
});
