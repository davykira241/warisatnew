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
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
        .map(match => match[1])
        .filter(script => script.trim());
    assert.ok(scripts.length > 0, 'Le script principal de l’interface doit être présent.');
    assert.doesNotThrow(() => new vm.Script(scripts.at(-1), { filename: 'index.html:inline-script' }));
    assert.match(scripts.at(-1), /planMediaPlayback/);
    assert.match(scripts.at(-1), /handleMediaPlaybackFailure/);
    assert.match(scripts.at(-1), /openDetectedMediaWithAi/);
    assert.match(scripts.at(-1), /context\.playbackConfirmed/);
    assert.match(scripts.at(-1), /prepareBrowserMediaUrl/);
});

test('MPV fallback uses structured IPC events rather than human log parsing', () => {
    const manager = fs.readFileSync(path.join(projectRoot, 'desktop/mpv/mpv-manager.cjs'), 'utf8');
    assert.match(manager, /playback-restart/);
    assert.match(manager, /file_error/);
    assert.doesNotMatch(manager, /log-message|request_log_messages/);
});


test('the isolated Films download overlay and preload are syntactically valid and sandboxed', () => {
    const preloadPath = 'desktop/film-download-overlay-preload.cjs';
    const preload = fs.readFileSync(path.join(projectRoot, preloadPath), 'utf8');
    assert.doesNotThrow(() => new vm.Script(preload, { filename: preloadPath }));

    const overlayPath = 'desktop/film-download-overlay.html';
    const overlay = fs.readFileSync(path.join(projectRoot, overlayPath), 'utf8');
    const scripts = [...overlay.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
        .map(match => match[1])
        .filter(script => script.trim());
    assert.equal(scripts.length, 1, 'L’assistant flottant doit avoir un script applicatif unique.');
    assert.doesNotThrow(() => new vm.Script(scripts[0], { filename: overlayPath + ':inline-script' }));
    assert.match(scripts[0], /warisatFilmDownload/);
    assert.match(scripts[0], /onProgress/);

    const manager = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    assert.match(manager, /contextIsolation:\s*true/);
    assert.match(manager, /nodeIntegration:\s*false/);
    assert.match(manager, /sandbox:\s*true/);
    assert.match(manager, /film-download-overlay-preload\.cjs/);
    assert.match(manager, /film-download-overlay\.html/);
});
