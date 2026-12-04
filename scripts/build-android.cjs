const fs = require('node:fs');
const path = require('node:path');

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

try {
    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(output, { recursive: true });

    fs.copyFileSync(requireFile('index.html'), path.join(output, 'index.html'));
    fs.copyFileSync(requireFile('supabase-config.js'), path.join(output, 'supabase-config.js'));
    copyDirectory(path.join(root, 'image'), path.join(output, 'image'));

    console.log('Assets Web WariSat Android préparés dans dist-mobile/.');
} catch (error) {
    console.error('Préparation Android impossible :', error.message);
    process.exitCode = 1;
}
