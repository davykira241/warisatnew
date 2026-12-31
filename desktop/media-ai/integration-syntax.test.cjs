const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '../..');

test('Desktop main, preload and MPV bridge remain syntactically valid', () => {
    for (const relativePath of [
        'desktop/main.cjs',
        'desktop/preload.cjs',
        'desktop/mpv/mpv-ipc.cjs',
        'desktop/mpv/mpv-manager.cjs',
        'desktop/media-ai/media-ai-engine.cjs'
    ]) {
        const source = fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
        assert.doesNotThrow(() => new vm.Script(source, { filename: relativePath }), relativePath);
    }
});

test('inline Desktop renderer script is syntactically valid and connected to the AI policy', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script\\b[^>]*>([\\s\\S]*?)<\\/script>/gi)]
        .map(match => match[1])
        .filter(script => script.trim());
    assert.ok(scripts.length > 0, 'Le script principal de l’interface doit être présent.');
    assert.doesNotThrow(() => new vm.Script(scripts.at(-1), { filename: 'index.html:inline-script' }));
    assert.match(scripts.at(-1), /planMediaPlayback/);
    assert.match(scripts.at(-1), /handleMediaPlaybackFailure/);
});
