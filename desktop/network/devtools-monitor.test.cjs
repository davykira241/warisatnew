const test = require('node:test');
const assert = require('node:assert/strict');
const { DevtoolsMonitor, isDownloadableMedia } = require('./devtools-monitor.cjs');

function buildMonitor() {
    const emitted = [];
    const webContents = {
        getURL: () => 'https://films.example/watch/movie',
        isDestroyed: () => false
    };
    const monitor = new DevtoolsMonitor(webContents, {
        onMediaDetected: media => emitted.push(media)
    });
    return { monitor, emitted };
}

function recordResponse(monitor, {
    id,
    url,
    pageUrl = 'https://films.example/watch/movie',
    resourceType = 'Media',
    mimeType = 'video/mp4',
    status = 200,
    blockedReason
}) {
    monitor.handleProtocolMessage('Network.requestWillBeSent', {
        requestId: id,
        frameId: 'frame-1',
        type: resourceType,
        request: {
            url,
            headers: {
                Referer: pageUrl,
                Origin: 'https://films.example',
                Authorization: 'Bearer must-not-be-emitted'
            }
        }
    });
    monitor.handleProtocolMessage('Network.responseReceived', {
        requestId: id,
        response: { status, mimeType, blockedReason }
    });
}

test('detects successful video responses without requiring an adblock failure', () => {
    const { monitor, emitted } = buildMonitor();
    recordResponse(monitor, {
        id: 'video-1',
        url: 'https://cdn.example/film.mp4?sig=private-signature'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, 'mp4');
    assert.equal(emitted[0].title, 'film');
    assert.equal(emitted[0].url.includes('private-signature'), false);
    assert.equal(emitted[0].url.includes('?'), false);

    const stored = monitor.detector.get(emitted[0].id);
    assert.ok(stored);
    assert.equal(stored.url.includes('private-signature'), true);
    assert.equal(stored.headers.authorization, undefined);
});

test('detects HLS playlists but ignores transport and fragment segments', () => {
    const { monitor, emitted } = buildMonitor();
    recordResponse(monitor, {
        id: 'playlist',
        url: 'https://cdn.example/master.m3u8?token=abc',
        mimeType: 'application/vnd.apple.mpegurl',
        resourceType: 'XHR'
    });
    recordResponse(monitor, {
        id: 'transport-segment',
        url: 'https://cdn.example/segment-0001.ts',
        mimeType: 'video/mp2t',
        resourceType: 'Media'
    });
    recordResponse(monitor, {
        id: 'fragment-segment',
        url: 'https://cdn.example/chunk-0001.m4s',
        mimeType: 'video/iso.segment',
        resourceType: 'Media'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, 'hls');
});

test('accepts only recognized downloadable video formats', () => {
    assert.equal(isDownloadableMedia({ type: 'mp4' }), true);
    assert.equal(isDownloadableMedia({ type: 'mkv' }), true);
    assert.equal(isDownloadableMedia({ type: 'hls' }), true);
    assert.equal(isDownloadableMedia({ type: 'mpeg-ts' }), false);
    assert.equal(isDownloadableMedia({ type: 'segment' }), false);
    assert.equal(isDownloadableMedia({ type: 'dash' }), false);
    assert.equal(isDownloadableMedia({ type: 'image' }), false);
});

test('a blocked video response can be offered, but a blocked image is ignored', () => {
    const { monitor, emitted } = buildMonitor();
    recordResponse(monitor, {
        id: 'blocked-video',
        url: 'https://cdn.example/film.mp4',
        blockedReason: 'net::ERR_BLOCKED_BY_CLIENT'
    });
    recordResponse(monitor, {
        id: 'blocked-image',
        url: 'https://cdn.example/poster.jpg',
        mimeType: 'image/jpeg',
        resourceType: 'Image',
        blockedReason: 'net::ERR_BLOCKED_BY_CLIENT'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, 'mp4');
});
