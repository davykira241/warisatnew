const test = require('node:test');
const assert = require('node:assert/strict');
const { DevtoolsMonitor, isDownloadableMedia } = require('./devtools-monitor.cjs');

function buildMonitor({ documentTitle = '' } = {}) {
    const emitted = [];
    const pageUrl = 'https://films.example/watch/movie';
    const webContents = {
        getURL: () => pageUrl,
        isDestroyed: () => false,
        mainFrame: documentTitle ? {
            url: pageUrl,
            frames: [],
            isDestroyed: () => false,
            executeJavaScript: async () => documentTitle
        } : null
    };
    const monitor = new DevtoolsMonitor(webContents, {
        onMediaDetected: media => emitted.push(media)
    });
    return { monitor, emitted, pageUrl };
}

async function recordResponse(monitor, {
    id,
    url,
    pageUrl = 'https://films.example/watch/movie',
    resourceType = 'Media',
    mimeType = 'video/mp4',
    status = 200,
    blockedReason,
    responseHeaders = {},
    responseUrl
}) {
    monitor.frames.update({ id: 'frame-1', url: pageUrl }, {
        rootSession: true,
        fallbackPageUrl: pageUrl
    });
    monitor.handleProtocolMessage('Network.requestWillBeSent', {
        requestId: id,
        frameId: 'frame-1',
        type: resourceType,
        request: {
            url,
            headers: {
                Referer: pageUrl,
                Origin: 'https://films.example',
                Authorization: 'Bearer must-not-be-emitted',
                Cookie: 'session=must-not-be-emitted'
            }
        }
    });
    return monitor.handleProtocolMessage('Network.responseReceived', {
        requestId: id,
        response: { status, mimeType, blockedReason, headers: responseHeaders, url: responseUrl }
    });
}

test('detects successful video responses without requiring an adblock failure', async () => {
    const { monitor, emitted } = buildMonitor();
    await recordResponse(monitor, {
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
    assert.equal(stored.headers.cookie, undefined);
});

test('detects HLS playlists but ignores transport and fragment segments', async () => {
    const { monitor, emitted } = buildMonitor();
    await recordResponse(monitor, {
        id: 'playlist',
        url: 'https://cdn.example/master.m3u8?token=abc',
        mimeType: 'application/vnd.apple.mpegurl',
        resourceType: 'XHR'
    });
    await recordResponse(monitor, {
        id: 'transport-segment',
        url: 'https://cdn.example/segment-0001.ts',
        mimeType: 'video/mp2t',
        resourceType: 'Media'
    });
    await recordResponse(monitor, {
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
    assert.equal(isDownloadableMedia({ type: 'mpeg-ts' }), true);
    assert.equal(isDownloadableMedia({ type: 'segment' }), false);
    assert.equal(isDownloadableMedia({ type: 'dash' }), false);
    assert.equal(isDownloadableMedia({ type: 'image' }), false);
});

test('detects standalone MPEG-TS files while filtering only fragment-like TS requests following HLS', async () => {
    const standalone = buildMonitor();
    await recordResponse(standalone.monitor, {
        id: 'standalone-ts',
        url: 'https://cdn.example/catalogue/film-complet.ts?signature=private',
        mimeType: 'video/mp2t',
        resourceType: 'Media'
    });
    assert.equal(standalone.emitted.length, 1);
    assert.equal(standalone.emitted[0].type, 'mpeg-ts');
    assert.equal(standalone.emitted[0].url.includes('signature'), false);

    const hls = buildMonitor();
    await recordResponse(hls.monitor, {
        id: 'playlist-ts',
        url: 'https://cdn.example/master.m3u8?token=private',
        mimeType: 'application/vnd.apple.mpegurl',
        resourceType: 'XHR'
    });
    await recordResponse(hls.monitor, {
        id: 'segment-ts',
        url: 'https://cdn.example/segment-0001.ts',
        mimeType: 'video/mp2t',
        resourceType: 'Media'
    });
    await recordResponse(hls.monitor, {
        id: 'direct-film-ts',
        url: 'https://cdn.example/catalogue/film-complet.ts?signature=private',
        mimeType: 'video/mp2t',
        resourceType: 'Media'
    });
    assert.equal(hls.emitted.length, 2);
    assert.equal(hls.emitted.some(item => item.type === 'mpeg-ts'), true);
    assert.equal(hls.emitted.some(item => item.type === 'hls'), true);
});

test('a blocked video response can be offered, but a blocked image is ignored', async () => {
    const { monitor, emitted } = buildMonitor();
    await recordResponse(monitor, {
        id: 'blocked-video',
        url: 'https://cdn.example/film.mp4',
        blockedReason: 'net::ERR_BLOCKED_BY_CLIENT'
    });
    await recordResponse(monitor, {
        id: 'blocked-image',
        url: 'https://cdn.example/poster.jpg',
        mimeType: 'image/jpeg',
        resourceType: 'Image',
        blockedReason: 'net::ERR_BLOCKED_BY_CLIENT'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].type, 'mp4');
});

test('uses the actual title of the media frame when the stream URL is opaque', async () => {
    const { monitor, emitted } = buildMonitor({ documentTitle: 'Le Grand Film - Films' });
    await recordResponse(monitor, {
        id: 'opaque-video',
        url: 'https://cdn.example/get.php?id=7834&token=private',
        resourceType: 'XHR',
        mimeType: 'video/mp4'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].title, 'Le Grand Film - Films');
});

test('uses a safe Content-Disposition filename before generic playlist names', async () => {
    const { monitor, emitted } = buildMonitor();
    await recordResponse(monitor, {
        id: 'named-playlist',
        url: 'https://cdn.example/master.m3u8?token=private',
        mimeType: 'application/vnd.apple.mpegurl',
        resourceType: 'XHR',
        responseHeaders: {
            'Content-Disposition': "attachment; filename*=UTF-8''Le%20Film.mp4",
            'Set-Cookie': 'must-not-be-forwarded'
        }
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].title, 'Le Film');
    assert.equal(JSON.stringify(emitted[0]).includes('must-not-be-forwarded'), false);
});


test('uses the final redirected media URL to recover a title from an opaque request URL', async () => {
    const { monitor, emitted } = buildMonitor();
    await recordResponse(monitor, {
        id: 'redirected-video',
        url: 'https://cdn.example/get.php?id=7834&token=private',
        responseUrl: 'https://media.example/catalogue/Le-Film-Final.mp4',
        resourceType: 'XHR',
        mimeType: 'video/mp4'
    });

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].title, 'Le-Film-Final');
    assert.equal(emitted[0].url.includes('private'), false);
});
