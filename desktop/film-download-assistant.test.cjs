const test = require('node:test');
const assert = require('node:assert/strict');
const {
    sanitizeDownloadTitle,
    suggestMediaTitle,
    createDownloadAssistantToken
} = require('./film-download-assistant.cjs');

test('sanitizes the download title for a local Windows filename', () => {
    assert.equal(sanitizeDownloadTitle('../Film: test?.mp4'), 'Film test .mp4');
    assert.equal(sanitizeDownloadTitle('  '), 'Vidéo WariSat');
    assert.equal(sanitizeDownloadTitle('A'.repeat(150)).length, 100);
});

test('suggests a readable video title without signed URL parameters', () => {
    assert.equal(
        suggestMediaTitle('https://cdn.example/The-Film.mp4?signature=secret'),
        'The-Film'
    );
    assert.equal(
        suggestMediaTitle('https://cdn.example/master.m3u8', 'https://films.example/watch/episode-4'),
        'episode-4'
    );
    assert.equal(suggestMediaTitle('not-a-url'), 'Vidéo WariSat');
});

test('creates unique UUID request tokens for the native download overlay', () => {
    const first = createDownloadAssistantToken();
    const second = createDownloadAssistantToken();
    assert.match(first, /^[0-9a-f-]{36}$/i);
    assert.notEqual(first, second);
});
