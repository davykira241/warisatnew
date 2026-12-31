'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
    N_m3u8DlRunner,
    assertLocalProxyManifestUrl,
    buildDownloadArguments
} = require('./n-m3u8dl-runner.cjs');

const localManifest = 'http://127.0.0.1:43123/s/abcdefghijklmnopqrstuvwx_1234567890-abcdefghijk';

test('accepte uniquement une playlist du proxy local WariSat', () => {
    assert.equal(assertLocalProxyManifestUrl(localManifest), localManifest);
    assert.throws(() => assertLocalProxyManifestUrl('https://cdn.example/master.m3u8'));
    assert.throws(() => assertLocalProxyManifestUrl('http://127.0.0.1:43123/offline/id/video.mkv'));
    assert.throws(() => assertLocalProxyManifestUrl('http://127.0.0.1:43123/s/token?secret=value'));
});

test('construit des arguments sûrs avec sélection audio/vidéo et mux MKV', () => {
    const args = buildDownloadArguments({
        url: localManifest,
        outputDirectory: 'C:\\WariSat\\output folder',
        temporaryDirectory: 'C:\\WariSat\\temporary folder',
        ffmpegBinaryPath: 'C:\\WariSat\\ffmpeg\\ffmpeg.exe'
    });

    assert.equal(args[0], localManifest);
    assert.ok(args.includes('--no-config'));
    assert.ok(args.includes('--auto-select'));
    assert.ok(args.includes('--concurrent-download'));
    const threadCountIndex = args.indexOf('--thread-count');
    assert.equal(args[threadCountIndex + 1], '12');
    assert.ok(args.includes('--ffmpeg-binary-path'));
    assert.ok(args.includes('C:\\WariSat\\ffmpeg\\ffmpeg.exe'));
    assert.ok(args.includes('--mux-after-done'));
    assert.ok(args.includes('format=mkv'));
    assert.equal(args.includes('--key'), false);
    assert.equal(args.includes('--custom-hls-key'), false);
});

test('runs the HLS engine, verifies a video stream and returns the muxed file', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-nre-runner-'));
    const executablePath = path.join(root, 'N_m3u8DL-RE.exe');
    const ffmpegPath = path.join(root, 'ffmpeg.exe');
    const ffprobePath = path.join(root, 'ffprobe.exe');
    const outputDirectory = path.join(root, 'output');
    const temporaryDirectory = path.join(root, 'temporary');
    await Promise.all([
        fs.writeFile(executablePath, 'test'),
        fs.writeFile(ffmpegPath, 'test'),
        fs.writeFile(ffprobePath, 'test')
    ]);

    const spawnImpl = (executable, args) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => { child.killed = true; };
        queueMicrotask(async () => {
            if (path.basename(executable).toLowerCase() === 'n_m3u8dl-re.exe') {
                const saveDirectory = args[args.indexOf('--save-dir') + 1];
                await fs.writeFile(path.join(saveDirectory, 'video.mkv'), Buffer.from('fake-mkv'));
                child.stdout.end('Mux completed\n');
                child.stderr.end();
            } else {
                child.stdout.end('video\naudio\n');
                child.stderr.end();
            }
            child.emit('close', 0, null);
        });
        return child;
    };

    try {
        const runner = new N_m3u8DlRunner({
            executablePath,
            ffmpegPath,
            ffprobePath,
            spawnImpl,
            platform: 'win32'
        });
        const result = await runner.download({
            url: localManifest,
            outputDirectory,
            temporaryDirectory
        });
        assert.equal(result.fileName, 'video.mkv');
        assert.equal(result.size, 8);
        assert.equal(await fs.readFile(result.filePath, 'utf8'), 'fake-mkv');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('refuses HLS outputs without both a video and an audio track', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-nre-audio-only-'));
    const executablePath = path.join(root, 'N_m3u8DL-RE.exe');
    const ffmpegPath = path.join(root, 'ffmpeg.exe');
    const ffprobePath = path.join(root, 'ffprobe.exe');
    await Promise.all([
        fs.writeFile(executablePath, 'test'),
        fs.writeFile(ffmpegPath, 'test'),
        fs.writeFile(ffprobePath, 'test')
    ]);
    let calls = 0;

    const spawnImpl = (executable, args) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stderr = new PassThrough();
        child.kill = () => {};
        queueMicrotask(async () => {
            if (path.basename(executable).toLowerCase() === 'n_m3u8dl-re.exe') {
                const saveDirectory = args[args.indexOf('--save-dir') + 1];
                await fs.writeFile(path.join(saveDirectory, 'video.mkv'), Buffer.from('fake-audio'));
                child.stdout.end();
            } else {
                calls += 1;
                child.stdout.end('audio\n');
            }
            child.stderr.end();
            child.emit('close', 0, null);
        });
        return child;
    };

    try {
        const runner = new N_m3u8DlRunner({
            executablePath,
            ffmpegPath,
            ffprobePath,
            spawnImpl,
            platform: 'win32'
        });
        await assert.rejects(
            runner.download({
                url: localManifest,
                outputDirectory: path.join(root, 'output'),
                temporaryDirectory: path.join(root, 'temporary')
            }),
            /piste vidéo et audio/
        );
        assert.equal(calls, 1);

        const videoOnlyRunner = new N_m3u8DlRunner({
            executablePath,
            ffmpegPath,
            ffprobePath,
            spawnImpl: (executable, args) => {
                const child = new EventEmitter();
                child.stdout = new PassThrough();
                child.stderr = new PassThrough();
                child.kill = () => {};
                queueMicrotask(async () => {
                    if (path.basename(executable).toLowerCase() === 'n_m3u8dl-re.exe') {
                        const saveDirectory = args[args.indexOf('--save-dir') + 1];
                        await fs.writeFile(path.join(saveDirectory, 'video.mkv'), Buffer.from('fake-video'));
                        child.stdout.end();
                    } else {
                        child.stdout.end('video\n');
                    }
                    child.stderr.end();
                    child.emit('close', 0, null);
                });
                return child;
            },
            platform: 'win32'
        });
        await assert.rejects(
            videoOnlyRunner.download({
                url: localManifest,
                outputDirectory: path.join(root, 'video-only-output'),
                temporaryDirectory: path.join(root, 'video-only-temporary')
            }),
            /piste vidéo et audio/
        );
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
