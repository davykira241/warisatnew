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


test('prefers server filenames and page titles over opaque stream URLs', () => {
    assert.equal(
        suggestMediaTitle(
            'https://cdn.example/get.php?id=12&token=private',
            'https://player.example/watch/episode',
            { 'content-disposition': "attachment; filename*=UTF-8''La%20Grande%20Soiree.mp4" }
        ),
        'La Grande Soiree'
    );
    assert.equal(
        suggestMediaTitle(
            'https://cdn.example/master.m3u8',
            'https://player.example/watch/episode',
            {},
            'The Real Movie'
        ),
        'The Real Movie'
    );
    assert.equal(
        suggestMediaTitle('https://cdn.example/video.mp4?title=Movie+Name'),
        'Movie Name'
    );
});


test('does not mistake generic player routes for the video title', () => {
    assert.equal(
        suggestMediaTitle('https://cdn.example/master.m3u8', 'https://player.example/watch/movie'),
        'Vidéo WariSat'
    );
});
