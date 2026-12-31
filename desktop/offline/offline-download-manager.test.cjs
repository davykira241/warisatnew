const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
    OfflineDownloadManager,
    sanitizeTitle,
    extensionForDirect,
    OFFLINE_STREAM_HIGH_WATER_MARK,
    OFFLINE_PROGRESS_INTERVAL_BYTES
} = require('./offline-download-manager.cjs');

test('uses larger stream buffers and less frequent progress updates', () => {
    assert.equal(OFFLINE_STREAM_HIGH_WATER_MARK, 1024 * 1024);
    assert.equal(OFFLINE_PROGRESS_INTERVAL_BYTES, 1024 * 1024);
});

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

        const playbackUrl = manager.getPlaybackUrl(started.id);
        const offlineResponse = await fetch(playbackUrl);
        assert.equal(offlineResponse.status, 200);
        assert.deepEqual(Buffer.from(await offlineResponse.arrayBuffer()), bytes);

        const seekResponse = await fetch(playbackUrl, { headers: { Range: 'bytes=0-5' } });
        assert.equal(seekResponse.status, 206);
        assert.equal(seekResponse.headers.get('accept-ranges'), 'bytes');
        assert.equal(seekResponse.headers.get('content-range'), 'bytes 0-5/' + bytes.length);
        assert.deepEqual(Buffer.from(await seekResponse.arrayBuffer()), bytes.subarray(0, 6));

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
    const payload = Buffer.alloc(3 * 1024 * 1024, 0x61);
    const progressEvents = [];
    let segmentIndex = 0;
    const streamProxy = { port: 43002 };
    const streamManager = {
        streamProxy,
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43002/s/progress-token', proxied: true };
        }
    };
    const chunkSize = 180 * 1024;
    const chunks = Array.from(
        { length: Math.ceil(payload.length / chunkSize) },
        (_, index) => payload.subarray(
            index * chunkSize,
            Math.min(payload.length, (index + 1) * chunkSize)
        )
    );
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
        maxBytes: 4 * 1024 * 1024,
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
            progress.downloadedBytes >= 1024 * 1024 &&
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


test('selects a verified HLS master with separate audio and video renditions', async () => {
    const rootPath=await fs.mkdtemp(path.join(os.tmpdir(),'warisat-offline-source-analysis-'));
    const port=43123, rootUrl='http://127.0.0.1:'+port+'/s/root';
    const videoUrl='http://127.0.0.1:'+port+'/s/video';
    const audioUrl='http://127.0.0.1:'+port+'/s/audio';
    const playlists=new Map([
        [rootUrl,[
            '#EXTM3U',
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Français",DEFAULT=YES,URI="'+audioUrl+'"',
            '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="audio"',
            videoUrl
        ].join('\n')],
        [videoUrl,['#EXTM3U','#EXTINF:8,','video-1.ts','#EXT-X-ENDLIST'].join('\n')],
        [audioUrl,['#EXTM3U','#EXTINF:8,','audio-1.aac','#EXT-X-ENDLIST'].join('\n')]
    ]);
    const streamManager={streamProxy:{port},async prepareBrowserPlayback(){return {url:rootUrl,proxied:true};}};
    const electronSession={async fetch(url){
        if(!playlists.has(url)) return new Response('not found',{status:404});
        return new Response(playlists.get(url),{status:200,headers:{'content-type':'application/vnd.apple.mpegurl'}});
    }};
    const manager=new OfflineDownloadManager({rootPath,electronSession,streamManager});
    try {
        const result=await manager.inspectDownloadSources([{
            id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            url:'https://cdn.example/master.m3u8?sig=private',
            mimeType:'application/vnd.apple.mpegurl',resourceType:'Media',status:200,timestamp:Date.now()
        }]);
        assert.equal(result.length,1);
        assert.equal(result[0].eligible,true);
        assert.equal(result[0].kind,'hls-master-vod');
        assert.equal(result[0].manifest.hasSeparateAudio,true);
        assert.equal(result[0].manifest.verifiedVideoVariantCount,1);
        assert.equal(result[0].manifest.verifiedAudioRenditionCount,1);
        assert.equal(JSON.stringify(result).includes('sig=private'),false);
    } finally { await manager.close(); await fs.rm(rootPath,{recursive:true,force:true}); }
});

test('rejects a live HLS master when its video variant has no ENDLIST', async () => {
    const rootPath=await fs.mkdtemp(path.join(os.tmpdir(),'warisat-offline-live-analysis-'));
    const port=43124, rootUrl='http://127.0.0.1:'+port+'/s/root';
    const videoUrl='http://127.0.0.1:'+port+'/s/video';
    const streamManager={streamProxy:{port},async prepareBrowserPlayback(){return {url:rootUrl,proxied:true};}};
    const electronSession={async fetch(url){
        const body=url===rootUrl
            ? ['#EXTM3U','#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',videoUrl].join('\n')
            : ['#EXTM3U','#EXTINF:8,','segment.ts'].join('\n');
        return new Response(body,{status:200,headers:{'content-type':'application/vnd.apple.mpegurl'}});
    }};
    const manager=new OfflineDownloadManager({rootPath,electronSession,streamManager});
    try {
        const result=await manager.inspectDownloadSources([{
            id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',url:'https://cdn.example/live.m3u8',
            mimeType:'application/vnd.apple.mpegurl',resourceType:'Media',status:200
        }]);
        assert.equal(result[0].eligible,false);
        assert.equal(result[0].reasonCode,'live-or-incomplete');
    } finally { await manager.close(); await fs.rm(rootPath,{recursive:true,force:true}); }
});

test('rejects encrypted HLS playlists without exposing key URIs in analysis output', async () => {
    const rootPath=await fs.mkdtemp(path.join(os.tmpdir(),'warisat-offline-protected-analysis-'));
    const port=43125, rootUrl='http://127.0.0.1:'+port+'/s/root';
    const streamManager={streamProxy:{port},async prepareBrowserPlayback(){return {url:rootUrl,proxied:true};}};
    const electronSession={async fetch(){return new Response([
        '#EXTM3U','#EXT-X-KEY:METHOD=AES-128,URI="private-key"',
        '#EXTINF:8,','segment.ts','#EXT-X-ENDLIST'
    ].join('\n'),{status:200,headers:{'content-type':'application/vnd.apple.mpegurl'}});}};
    const manager=new OfflineDownloadManager({rootPath,electronSession,streamManager});
    try {
        const result=await manager.inspectDownloadSources([{
            id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',url:'https://cdn.example/protected.m3u8',
            mimeType:'application/vnd.apple.mpegurl',resourceType:'Media',status:200
        }]);
        assert.equal(result[0].eligible,false);
        assert.equal(result[0].reasonCode,'encrypted-or-protected');
        assert.equal(JSON.stringify(result).includes('private-key'),false);
    } finally { await manager.close(); await fs.rm(rootPath,{recursive:true,force:true}); }
});


test('applique les métadonnées et jaquettes aux téléchargements WariSat standards', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-standard-metadata-'));
    const bytes = Buffer.from('standard-video-bytes');
    const imageBytes = Buffer.from('cached-poster');
    const streamManager = {
        streamProxy: { port: 43215 },
        async prepareBrowserPlayback() {
            return { url: 'http://127.0.0.1:43215/s/standard-metadata', proxied: true };
        }
    };
    const electronSession = {
        async fetch(url) {
            if (url.includes('/poster.jpg')) {
                return new Response(imageBytes, { status: 200, headers: { 'content-type': 'image/jpeg' } });
            }
            return new Response(bytes, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) } });
        }
    };
    const updated = [];
    const manager = new OfflineDownloadManager({
        rootPath, electronSession, streamManager, maxBytes: 1024,
        onMetadataUpdated: item => updated.push(item.id)
    });
    try {
        await manager.initialize();
        const started = await manager.startDownload({
            stream: { url: 'https://cdn.example/standard.mp4', mimeType: 'video/mp4' },
            title: 'Nom de fichier'
        });
        assert.equal((await manager.setDownloadMetadata(started.id, {
            title: 'Titre enrichi',
            overview: 'Synopsis local.',
            releaseDate: '2022-05-01',
            genres: ['Aventure'],
            posterUrl: 'https://cdn.films.example/poster.jpg'
        })).pending, true);

        let snapshot = manager.listDownloads();
        for (let attempt = 0; attempt < 100 && snapshot.active.length; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 10));
            snapshot = manager.listDownloads();
        }
        for (let attempt = 0; attempt < 50 &&
            (!snapshot.items[0]?.posterUrl?.includes('/cover/') || !updated.includes(started.id)); attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            snapshot = manager.listDownloads();
        }
        assert.equal(snapshot.active.length, 0);
        assert.equal(snapshot.items[0].title, 'Titre enrichi');
        assert.equal(snapshot.items[0].metadata.year, '2022');
        assert.equal(snapshot.items[0].posterUrl.includes('/cover/'), true);
        assert.equal(snapshot.items[0].posterUrl.endsWith('/poster'), true);
        assert.ok(updated.includes(started.id));
        const cover = await fetch(snapshot.items[0].posterUrl);
        assert.deepEqual(Buffer.from(await cover.arrayBuffer()), imageBytes);
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});

test('imports a native Films site MKV into the Offline library and reports progress', async () => {
    const rootPath=await fs.mkdtemp(path.join(os.tmpdir(),'warisat-native-film-download-'));
    const events=[];
    const manager=new OfflineDownloadManager({
        rootPath,electronSession:{},streamManager:{streamProxy:{port:43210}},maxBytes:1024
    });
    manager.onProgress=event=>events.push(event);
    try {
        await manager.initialize();
        const started=await manager.startExternalDownload({
            fileName:'Le Film Complet.mkv',mimeType:'application/octet-stream',totalBytes:20
        });
        assert.equal(manager.listDownloads().active[0].source,'site');
        assert.equal(manager.reportExternalDownloadProgress(started.id,10,20),true);
        await fs.writeFile(started.filePath,Buffer.from('native-site-video'));
        const record=await manager.completeExternalDownload(started.id);
        assert.equal(record.kind,'file');
        assert.match(record.entryName,/\.mkv$/i);
        assert.equal(manager.listDownloads().active.length,0);
        assert.equal(manager.listDownloads().items.length,1);
        const reopened = new OfflineDownloadManager({rootPath,electronSession:{},streamManager:{streamProxy:{port:43210}},maxBytes:1024});
        await reopened.initialize();
        assert.equal(reopened.listDownloads().items[0].source,'site');
        await reopened.close();
        assert.ok(events.some(event=>event.source==='site'&&event.state==='downloading'));
        assert.ok(events.some(event=>event.source==='site'&&event.state==='completed'));
        const response=await fetch(manager.getPlaybackUrl(started.id));
        assert.equal(await response.text(),'native-site-video');
    } finally {
        await manager.close();
        await fs.rm(rootPath,{recursive:true,force:true});
    }
});

test('met à jour l’enregistrement final si les métadonnées arrivent pendant la fermeture du transfert', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-metadata-final-record-race-'));
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession: {},
        streamManager: { streamProxy: { port: 43216 } },
        maxBytes: 1024
    });
    try {
        await manager.initialize();
        const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        manager.records.set(id, {
            id, title: 'Ancien titre', kind: 'file', entryName: 'video.mp4',
            size: 100, completedAt: Date.now(), state: 'completed',
            metadata: null, posterFile: '', backdropFile: ''
        });
        const finishingJob = { id, state: 'downloading', metadata: null };
        manager.jobs.set(id, finishingJob);
        const result = await manager.setDownloadMetadata(id, {
            title: 'Titre définitif',
            overview: 'La fiche est arrivée après l’écriture du fichier.'
        });
        assert.equal(result.success, true);
        assert.equal(finishingJob.metadata, null);
        assert.equal(manager.records.get(id).title, 'Titre définitif');
        assert.equal(manager.records.get(id).metadata.overview, 'La fiche est arrivée après l’écriture du fichier.');
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});

test('sauvegarde les métadonnées du film et met les jaquettes en cache local pour la bibliothèque', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-film-metadata-cache-'));
    const posterBytes = Buffer.from('local-poster-image');
    const backdropBytes = Buffer.from('local-backdrop-image');
    const session = {
        async fetch(url) {
            const bytes = url.endsWith('/poster.jpg') ? posterBytes : backdropBytes;
            return new Response(bytes, {
                status: 200,
                headers: { 'content-type': 'image/jpeg', 'content-length': String(bytes.length) }
            });
        }
    };
    const manager = new OfflineDownloadManager({
        rootPath,
        electronSession: session,
        streamManager: { streamProxy: { port: 43213 } },
        maxBytes: 1024
    });

    try {
        await manager.initialize();
        const started = manager.startExternalDownload({
            fileName: 'download.mkv',
            mimeType: 'video/x-matroska'
        });
        assert.equal((await manager.setExternalDownloadMetadata(started.id, {
            title: 'Le Film Premium',
            overview: 'Un synopsis de démonstration.',
            releaseDate: '2024-09-20',
            genres: ['Drame', 'Thriller'],
            runtime: 118,
            rating: 8.2,
            posterUrl: 'https://cdn.films.example/poster.jpg',
            backdropUrl: 'https://cdn.films.example/backdrop.jpg'
        })).pending, true);
        await fs.writeFile(started.filePath, Buffer.from('native-video'));
        const record = await manager.completeExternalDownload(started.id);
        assert.equal(record.id, started.id);

        let item = manager.listDownloads().items[0];
        for (let attempt = 0; attempt < 50 && !item.posterUrl.startsWith('http://127.0.0.1:'); attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 20));
            item = manager.listDownloads().items[0];
        }
        assert.equal(item.title, 'Le Film Premium');
        assert.equal(item.metadata.year, '2024');
        assert.deepEqual(item.metadata.genres, ['Drame', 'Thriller']);
        assert.equal(item.metadata.runtime, 118);
        assert.equal(item.posterOffline, true);
        assert.equal(item.backdropOffline, true);
        assert.equal(item.posterUrl.includes('/cover/'), true);
        assert.equal(item.posterUrl.endsWith('/poster'), true);
        assert.equal(item.backdropUrl.includes('/cover/'), true);
        assert.equal(item.backdropUrl.endsWith('/backdrop'), true);

        const posterResponse = await fetch(item.posterUrl);
        assert.equal(posterResponse.headers.get('content-type'), 'image/jpeg');
        assert.deepEqual(Buffer.from(await posterResponse.arrayBuffer()), posterBytes);
        const backdropResponse = await fetch(item.backdropUrl);
        assert.deepEqual(Buffer.from(await backdropResponse.arrayBuffer()), backdropBytes);

        const reopened = new OfflineDownloadManager({
            rootPath,
            electronSession: {},
            streamManager: { streamProxy: { port: 43214 } },
            maxBytes: 1024
        });
        await reopened.initialize();
        const persisted = reopened.listDownloads().items[0];
        assert.equal(persisted.title, 'Le Film Premium');
        assert.equal(persisted.posterUrl.includes('/cover/'), true);
        assert.equal(persisted.posterUrl.endsWith('/poster'), true);
        const persistedPoster = await fetch(persisted.posterUrl);
        assert.deepEqual(Buffer.from(await persistedPoster.arrayBuffer()), posterBytes);
        await reopened.close();
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});

test('rejects unsupported native site downloads and enforces the existing 20 GB size limit', async () => {
    const rootPath=await fs.mkdtemp(path.join(os.tmpdir(),'warisat-native-film-reject-'));
    const manager=new OfflineDownloadManager({
        rootPath,electronSession:{},streamManager:{streamProxy:{port:43211}},maxBytes:16
    });
    try {
        await manager.initialize();
        assert.throws(() => manager.startExternalDownload({fileName:'page.html',mimeType:'text/html'}),/format vidéo accepté/);
        assert.throws(() => manager.startExternalDownload({fileName:'film.mp4',mimeType:'video/mp4',totalBytes:17}),/limite de stockage/);
    } finally {
        await manager.close();
        await fs.rm(rootPath,{recursive:true,force:true});
    }
});

test('recognizes AVI direct files and opaque MKV response filenames', () => {
    assert.equal(extensionForDirect('https://cdn.example/film.avi','application/octet-stream'),'avi');
    assert.equal(extensionForDirect('https://cdn.example/download','video/x-msvideo'),'avi');
    assert.equal(extensionForDirect('https://cdn.example/download.php','application/octet-stream',{'content-disposition':'attachment; filename="film.mkv"'}),'mkv');
});


test('uses the native Content-Disposition filename when DownloadItem only suggests a generic name', async () => {
    const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-native-content-disposition-'));
    const manager = new OfflineDownloadManager({
        rootPath, electronSession: {},
        streamManager: { streamProxy: { port: 43212 } },
        maxBytes: 1024
    });
    try {
        await manager.initialize();
        const started = await manager.startExternalDownload({
            fileName: 'download',
            mimeType: 'application/octet-stream',
            contentDisposition: "attachment; filename*=UTF-8''Le%20Vrai%20Film.mkv"
        });
        assert.equal(started.title, 'Le Vrai Film');
        assert.match(started.filePath, /source\.mkv$/i);
        await fs.writeFile(started.filePath, Buffer.from('movie'));
        const result = await manager.completeExternalDownload(started.id);
        assert.equal(result.source, 'site');
        assert.equal(result.title, 'Le Vrai Film');
    } finally {
        await manager.close();
        await fs.rm(rootPath, { recursive: true, force: true });
    }
});
