'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    isSignedFilmDownloadUrl,
    buildSignedFilmDownloadHeaders
} = require('./signed-film-download-url.cjs');

const validUrl = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&r=1048576&t=g&s=signature-token&fn=';

test('reconnaît uniquement les URL vidéo signées du chemin /dl/ de vidzy.org', () => {
    assert.equal(isSignedFilmDownloadUrl(validUrl), true);
    assert.equal(isSignedFilmDownloadUrl('https://vidzy.org/dl/movie/video.mkv?e=1798768231&s=abc'), true);
    assert.equal(isSignedFilmDownloadUrl('http://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&s=abc'), false);
    assert.equal(isSignedFilmDownloadUrl('https://vidzy.org/watch/sd.mp4?e=1798768231&s=abc'), false);
    assert.equal(isSignedFilmDownloadUrl('https://vidzy.org/dl/asset/sd.mp4?e=1798768231'), false);
    assert.equal(isSignedFilmDownloadUrl('https://notvidzy.org/dl/asset/sd.mp4?e=1798768231&s=abc'), false);
    assert.equal(isSignedFilmDownloadUrl('https://vidzy.org/dl/asset/page.html?e=1798768231&s=abc'), false);
    assert.equal(isSignedFilmDownloadUrl('javascript:alert(1)'), false);
});

test('respecte la politique Referer du lecteur et reprend le User-Agent de la vue Films', () => {
    const contents = {
        getURL: () => 'https://films.example/watch/42',
        getUserAgent: () => 'WariSatTest/4.8'
    };
    const crossOrigin = buildSignedFilmDownloadHeaders(contents, {
        referrer: { url: 'https://player.example/embed/42?session=123', policy: 'strict-origin-when-cross-origin' }
    }, validUrl);
    assert.deepEqual(crossOrigin, {
        Referer: 'https://player.example/',
        'User-Agent': 'WariSatTest/4.8'
    });

    const sameOrigin = buildSignedFilmDownloadHeaders(contents, {
        referrer: { url: 'https://films.example/watch/42?tab=player', policy: 'unsafe-url' }
    }, 'https://films.example/dl/video.mp4?e=1798768231&s=abc');
    assert.equal(sameOrigin.Referer, 'https://films.example/watch/42?tab=player');

    const noReferrer = buildSignedFilmDownloadHeaders(contents, {
        referrer: { url: 'https://player.example/embed/42', policy: 'no-referrer' }
    }, validUrl);
    assert.equal(noReferrer.Referer, undefined);

    assert.deepEqual(buildSignedFilmDownloadHeaders({
        getURL: () => 'javascript:alert(1)',
        getUserAgent: () => 'Agent\r\nInjected'
    }), {});
});
