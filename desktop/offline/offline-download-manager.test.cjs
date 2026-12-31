const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { OfflineDownloadManager, sanitizeTitle, parseHlsPlaylist, extensionForDirect } = require('./offline-download-manager.cjs');

test('sanitizes offline titles and keeps accepted direct video formats', () => {
    assert.equal(sanitizeTitle('../Film: test?.mp4'), 'Film test .mp4');
    assert.equal(extensionForDirect('https://cdn.example/movie.mp4?sig=private', ''), 'mp4');
    assert.equal(extensionForDirect('https://cdn.example/movie.ts?sig=private', 'video/mp2t'), 'ts');
    assert.equal(extensionForDirect('https://cdn.example/archive.zip', 'application/zip'), null);
});

test('downloads a standalone MPEG-TS source as an offline video file', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-ts-test-'));
    const bytes = Buffer.from('standalone-mpeg-ts-video');
    const streamProxy = { port: 43003 };
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43003/s/standalone-ts', proxied: true };
        }
    };
    const electronSession = {
        async fetch(url) {
            assert.equal(url, 'http://127.0.0.1:43003/s/standalone-ts');
            return new Response(bytes, {
                status: 200,
                headers: { 'content-type': 'video/mp2t', 'content-length': String(bytes.length) }
            });
        }
    };
    const manager = new OfflineDownloadManager({ rootPath, electronSession, streamManager, maxBytes: 1024 });

    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: {
                url: 'https://cdn.example/catalogue/film.ts?signature=private',
                mimeType: 'video/mp2t',
                resourceType: 'Media'
            },
            title: 'Film TS'
        });
        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 50 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            snapshot = manager.listDownloads();
        }
        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items.length, 1);
        assert.match(snapshot.items[0].entryName, /\.ts$/i);
        const response = await fetch(manager.getPlaybackUrl(started.id));
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});

test('selects the highest-bandwidth HLS variant', () => {
    const playlist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=600000',
        'http://127.0.0.1:44000/s/low',
        '#EXT-X-STREAM-INF:BANDWIDTH=2400000',
        'http://127.0.0.1:44000/s/high'
    ].join('\n');
    assert.deepEqual(parseHlsPlaylist(playlist), {
        kind: 'master',
        variantUrl: 'http://127.0.0.1:44000/s/high'
    });
});

test('rejects live, byte-range and encrypted HLS playlists for offline mode', () => {
    assert.throws(
        () => parseHlsPlaylist('#EXTM3U\n#EXTINF:5,\nsegment.ts'),
        /flux HLS en direct/
    );
    assert.throws(
        () => parseHlsPlaylist('#EXTM3U\n#EXT-X-BYTERANGE:100@0\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST'),
        /plages d’octets/
    );
    assert.throws(
        () => parseHlsPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST'),
        /chiffrée ou protégée/
    );
});

test('downloads a direct video through the local media proxy and serves it offline', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-test-'));
    const bytes = Buffer.from('sample-video-bytes');
    const streamProxy = { port: 43000 };
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43000/s/opaque-token', proxied: true };
        }
    };
    const electronSession = {
        async fetch(url) {
            assert.equal(url, 'http://127.0.0.1:43000/s/opaque-token');
            return new Response(bytes, {
                status: 200,
                headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) }
            });
        }
    };
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession,
        streamManager,
        maxBytes: 1024
    });

    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: {
                url: 'https://cdn.example/movie.mp4?token=secret-signature',
                mimeType: 'video/mp4',
                headers: { Referer: 'https://films.example/' }
            },
            title: 'Film de test'
        });
        assert.equal(started.state, 'downloading');

        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 50 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            snapshot = manager.listDownloads();
        }
        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items.length, 1);
        assert.equal(snapshot.items[0].title, 'Film de test');
        assert.equal(snapshot.items[0].size, bytes.length);

        const offlineResponse = await fetch(manager.getPlaybackUrl(started.id));
        assert.equal(offlineResponse.status, 200);
        assert.deepEqual(Buffer.from(await offlineResponse.arrayBuffer()), bytes);

        const persisted = await fs.readFile(path.join(rootPath, 'downloads.json'), 'utf8');
        assert.equal(persisted.includes('secret-signature'), false);
        assert.equal(persisted.includes('films.example'), false);
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});


test('downloads an HLS VOD playlist and serves its rewritten local segments', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-hls-test-'));
    const streamProxy = {
        port: 43001,
        sessions: new Map([
            ['master', { url: 'https://cdn.example/master.m3u8' }],
            ['media', { url: 'https://cdn.example/media.m3u8' }],
            ['segment1', { url: 'https://cdn.example/segment-1.ts' }],
            ['segment2', { url: 'https://cdn.example/segment-2.ts' }]
        ])
    };
    const master = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=1200000',
        'http://127.0.0.1:43001/s/media'
    ].join('\n');
    const media = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:4',
        '#EXTINF:4,',
        'http://127.0.0.1:43001/s/segment1',
        '#EXTINF:4,',
        'http://127.0.0.1:43001/s/segment2',
        '#EXT-X-ENDLIST'
    ].join('\n');
    const segmentBytes = {
        'http://127.0.0.1:43001/s/segment1': Buffer.from('segment-one'),
        'http://127.0.0.1:43001/s/segment2': Buffer.from('segment-two')
    };
    const electronSession = {
        async fetch(url) {
            if (url === 'http://127.0.0.1:43001/s/master') {
                return new Response(master, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
            }
            if (url === 'http://127.0.0.1:43001/s/media') {
                return new Response(media, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
            }
            const bytes = segmentBytes[url];
            if (bytes) {
                return new Response(bytes, {
                    status: 200,
                    headers: { 'content-type': 'video/mp2t', 'content-length': String(bytes.length) }
                });
            }
            throw new Error('Unexpected proxy request: ' + url);
        }
    };
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43001/s/master', proxied: true };
        }
    };
    const manager = new OfflineDownloadManager({ rootPath, electronSession, streamManager, maxBytes: 1024 });

    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: { url: 'https://cdn.example/master.m3u8?sig=private', mimeType: 'application/vnd.apple.mpegurl' },
            title: 'HLS de test'
        });
        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 50 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            snapshot = manager.listDownloads();
        }
        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items.length, 1);
        assert.equal(snapshot.items[0].kind, 'hls');
        const playlistResponse = await fetch(manager.getPlaybackUrl(started.id));
        assert.equal(playlistResponse.status, 200);
        const playlist = await playlistResponse.text();
        assert.match(playlist, /#EXT-X-ENDLIST/);
        assert.match(playlist, /segment-00001\.ts/);
        assert.match(playlist, /segment-00002\.ts/);
        const firstSegmentUrl = new URL('segment-00001.ts', manager.getPlaybackUrl(started.id));
        const segmentResponse = await fetch(firstSegmentUrl);
        assert.equal(segmentResponse.status, 200);
        assert.deepEqual(Buffer.from(await segmentResponse.arrayBuffer()), Buffer.from('segment-one'));
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});


test('streams live progress notifications while receiving a large direct video', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-progress-test-'));
    const payload = Buffer.alloc(600 * 1024, 0x61);
    const progressEvents = [];
    let segmentIndex = 0;
    const streamProxy = { port: 43002 };
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43002/s/progress-token', proxied: true };
        }
    };
    const chunks = [
        payload.subarray(0, 180 * 1024),
        payload.subarray(180 * 1024, 360 * 1024),
        payload.subarray(360 * 1024)
    ];
    const electronSession = {
        async fetch() {
            const body = new ReadableStream({
                async pull(controller) {
                    await new Promise(resolve => setImmediate(resolve));
                    if (segmentIndex < chunks.length) {
                        controller.enqueue(new Uint8Array(chunks[segmentIndex++]));
                    } else {
                        controller.close();
                    }
                }
            });
            return new Response(body, {
                status: 200,
                headers: { 'content-type': 'video/mp4', 'content-length': String(payload.length) }
            });
        }
    };
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession,
        streamManager,
        maxBytes: 1024 * 1024,
        onProgress: progress => progressEvents.push(progress)
    });

    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: { url: 'https://cdn.example/long-video.mp4', mimeType: 'video/mp4' },
            title: 'Longue vidéo'
        });
        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 100 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 10));
            snapshot = manager.listDownloads();
        }
        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items.length, 1);
        assert.equal(snapshot.items[0].size, payload.length);
        assert.ok(progressEvents.some(progress =>
            progress.state === 'downloading' &&
            progress.downloadedBytes >= 256 * 1024 &&
            progress.downloadedBytes < payload.length
        ));
        assert.ok(progressEvents.some(progress =>
            progress.state === 'completed' && progress.id === started.id
        ));
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});
