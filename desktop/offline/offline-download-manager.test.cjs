const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { OfflineDownloadManager, sanitizeTitle, extensionForDirect } = require('./offline-download-manager.cjs');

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


test('downloads an HLS master playlist with the integrated engine and stores a verified MKV', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-hls-engine-test-'));
    const streamProxy = { port: 43001 };
    const localMaster = 'http://127.0.0.1:43001/s/abcdefghijklmnopqrstuvwx_1234567890-abcdefghijk';
    let runnerInput = null;
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback(url, options) {
            assert.match(url, /master\.m3u8/);
            assert.equal(options.transferId, startedId);
            assert.equal(options.forceProxy, true);
            return { url: localMaster, proxied: true };
        }
    };
    let startedId = null;
    const hlsRunner = {
        async download(input) {
            runnerInput = input;
            const filePath = path.join(input.outputDirectory, 'video.mkv');
            await fs.writeFile(filePath, Buffer.from('verified-mkv-video'));
            return { filePath, fileName: 'video.mkv', size: 18 };
        }
    };
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession: { fetch: async () => { throw new Error('HLS must use the integrated engine, not the old JS segment downloader.'); } },
        streamManager,
        hlsRunner,
        maxBytes: 1024
    });

    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: {
                url: 'https://cdn.example/master.m3u8?sig=private',
                mimeType: 'application/vnd.apple.mpegurl',
                resourceType: 'Media'
            },
            title: 'HLS multipiste'
        });
        startedId = started.id;

        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 50 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            snapshot = manager.listDownloads();
        }

        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items.length, 1);
        assert.equal(snapshot.items[0].kind, 'hls');
        assert.equal(snapshot.items[0].entryName, 'video.mkv');
        assert.equal(snapshot.items[0].size, Buffer.byteLength('verified-mkv-video'));
        assert.equal(runnerInput.url, localMaster);
        assert.equal(runnerInput.signal instanceof AbortSignal, true);

        const response = await fetch(manager.getPlaybackUrl(started.id));
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /video\/x-matroska/);
        assert.equal(await response.text(), 'verified-mkv-video');
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});

test('rejects HLS downloads when the bundled engine is unavailable', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-offline-hls-missing-'));
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession: {},
        streamManager: { streamProxy: { port: 1 } },
        hlsRunner: null
    });
    try {
        await assert.rejects(
            manager.startDownload({
                stream: {
                    url: 'https://cdn.example/master.m3u8',
                    mimeType: 'application/vnd.apple.mpegurl'
                },
                title: 'Film HLS'
            }),
            /moteur HLS intégré est indisponible/
        );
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
