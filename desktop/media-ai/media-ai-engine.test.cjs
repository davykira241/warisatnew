const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MediaAiEngine, classifyFailure, classifyMedia } = require('./media-ai-engine.cjs');

async function createEngine(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-media-ai-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const engine = new MediaAiEngine({ storagePath: path.join(root, 'profile.json') });
    await engine.initialize();
    return { engine, storagePath: path.join(root, 'profile.json') };
}

test('classifies browser formats, HLS and native-only transport formats', () => {
    assert.equal(classifyMedia(new URL('https://cdn.example/live.m3u8')), 'hls');
    assert.equal(classifyMedia(new URL('https://cdn.example/movie.mkv')), 'video');
    assert.equal(classifyMedia(new URL('https://cdn.example/segment.ts')), 'transport');
    assert.equal(classifyMedia(new URL('https://cdn.example/audio.mp3')), 'audio');
});

test('prefers HLS.js/browser for HLS and MPV for transport streams', async t => {
    const { engine } = await createEngine(t);
    const hls = engine.planPlayback({ url: 'https://cdn.example/live.m3u8' });
    const transport = engine.planPlayback({ url: 'https://cdn.example/segment.ts' });
    assert.equal(hls.primaryEngine, 'browser');
    assert.equal(hls.fallbackEngine, 'mpv');
    assert.equal(transport.primaryEngine, 'mpv');
    assert.equal(transport.fallbackEngine, null);
});

test('forces MPV when Authorization headers are required', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({
        url: 'https://cdn.example/live.m3u8',
        headers: { authorization: 'Bearer private-token' }
    });
    assert.equal(plan.primaryEngine, 'mpv');
    assert.equal(plan.customHeadersRequired, true);
    assert.equal(plan.canFallback, false);
});

test('does not fall back for network, server, authentication or unknown failures', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({ url: 'https://cdn.example/movie.mp4' });
    for (const failureCategory of ['network', 'server', 'authentication', 'unknown', 'cancelled']) {
        assert.equal(engine.shouldFallback({ plan, fromEngine: 'browser', failureCategory }), false);
    }
    assert.equal(engine.shouldFallback({ plan, fromEngine: 'browser', failureCategory: 'format' }), true);
    assert.equal(engine.shouldFallback({ plan, fromEngine: 'browser', failureCategory: 'proxy' }), true);
    assert.equal(engine.shouldFallback({ plan, fromEngine: 'browser', failureCategory: 'format', fallbackAttempted: true }), false);
});

test('classifies representative media and network failures safely', () => {
    assert.equal(classifyFailure(new Error('No decoder found for codec hevc')), 'format');
    assert.equal(classifyFailure(new Error('Failed to resolve host: ERR_NAME_NOT_RESOLVED')), 'network');
    assert.equal(classifyFailure(new Error('HTTP error 403 Forbidden')), 'authentication');
    assert.equal(classifyFailure(new Error('Playback aborted by user')), 'cancelled');
    assert.equal(classifyFailure(Object.assign(new Error('spawn mpv ENOENT'), { code: 'ENOENT' })), 'crash');
});

test('learns a local engine preference from repeated outcomes', async t => {
    const { engine } = await createEngine(t);
    const firstPlan = engine.planPlayback({ url: 'https://cdn.example/movie.mp4' });
    for (let i = 0; i < 4; i += 1) {
        await engine.recordOutcome({ plan: firstPlan, engine: 'browser', success: true });
        await engine.recordOutcome({ plan: firstPlan, engine: 'mpv', success: false, failureCategory: 'format' });
    }
    const learnedPlan = engine.planPlayback({ url: 'https://cdn.example/movie.mp4' });
    assert.equal(learnedPlan.primaryEngine, 'browser');
    assert.equal(learnedPlan.learnedPreference, 'browser');
});

test('persists only hashed profiles and aggregate counters, not URLs or credentials', async t => {
    const { engine, storagePath } = await createEngine(t);
    const plan = engine.planPlayback({ url: 'https://cdn.example/movie.mp4?token=secret-value' });
    await engine.recordOutcome({ plan, engine: 'browser', success: true });
    const raw = await fs.readFile(storagePath, 'utf8');
    assert.equal(raw.includes('cdn.example'), false);
    assert.equal(raw.includes('secret-value'), false);
    assert.equal(raw.includes('movie.mp4'), false);
    const reopened = new MediaAiEngine({ storagePath });
    await reopened.initialize();
    assert.equal(reopened.getStatus().samples, 1);
});

test('uses MIME metadata when a stream URL has no filename extension', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({
        url: 'https://cdn.example/live?id=42',
        mimeType: 'video/mp4'
    });
    assert.equal(plan.primaryEngine, 'browser');
    assert.equal(plan.fallbackEngine, 'mpv');
});

test('learns a faster engine when reliability is equivalent', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({ url: 'https://cdn.example/movie.mp4' });
    for (let i = 0; i < 3; i += 1) {
        await engine.recordOutcome({ plan, engine: 'browser', success: true, startupMs: 900 });
        await engine.recordOutcome({ plan, engine: 'mpv', success: true, startupMs: 2400 });
    }
    const learned = engine.planPlayback({ url: 'https://cdn.example/movie.mp4' });
    assert.equal(learned.primaryEngine, 'browser');
    assert.equal(learned.learnedPreference, 'browser');
});

test('allows browser fallback when only proxy-compatible Referer headers are required', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({
        url: 'https://cdn.example/live.m3u8',
        headers: { referer: 'https://player.example/watch', 'user-agent': 'Warisat' }
    });
    assert.equal(plan.primaryEngine, 'browser');
    assert.equal(plan.fallbackEngine, 'mpv');
    assert.equal(plan.proxyHeadersRequired, true);
    assert.equal(plan.customHeadersRequired, false);
});

test('keeps browser fallback disabled for authorization headers', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planPlayback({
        url: 'https://cdn.example/movie.mp4',
        headers: { authorization: 'Bearer private' }
    });
    assert.equal(plan.primaryEngine, 'mpv');
    assert.equal(plan.customHeadersRequired, true);
    assert.equal(plan.canFallback, false);
});


test('ranks a verified HLS master with separate audio above direct files', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planDownloadSources([
        {
            id: '11111111-1111-4111-8111-111111111111',
            eligible: true,
            kind: 'direct-video',
            status: 200,
            timestamp: Date.now()
        },
        {
            id: '22222222-2222-4222-8222-222222222222',
            eligible: true,
            kind: 'hls-master-vod',
            status: 200,
            timestamp: Date.now(),
            manifest: {
                hasVideoVariant: true,
                hasSeparateAudio: true,
                variantCount: 3,
                verifiedVideoVariantCount: 2,
                verifiedAudioRenditionCount: 1
            }
        },
        {
            id: '33333333-3333-4333-8333-333333333333',
            eligible: false,
            reasonCode: 'not-a-video-source'
        }
    ]);
    assert.equal(plan.recommendedCandidateId, '22222222-2222-4222-8222-222222222222');
    assert.equal(plan.strategy, 'n-m3u8dl-re');
    assert.equal(plan.recommendation.reasonCode, 'hls-master-vod-audio');
    assert.equal(plan.eligibleCount, 2);
});

test('does not recommend live, protected or unverified playlists', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planDownloadSources([
        { id: '11111111-1111-4111-8111-111111111111', eligible: false, reasonCode: 'live-or-incomplete' },
        { id: '22222222-2222-4222-8222-222222222222', eligible: false, reasonCode: 'encrypted-or-protected' }
    ]);
    assert.equal(plan.recommendedCandidateId, null);
    assert.equal(plan.strategy, null);
    assert.equal(plan.eligibleCount, 0);
});

test('chooses a direct video file when no HLS candidate is available', async t => {
    const { engine } = await createEngine(t);
    const plan = engine.planDownloadSources([{
        id: '11111111-1111-4111-8111-111111111111',
        eligible: true,
        kind: 'direct-video',
        status: 206
    }]);
    assert.equal(plan.recommendedCandidateId, '11111111-1111-4111-8111-111111111111');
    assert.equal(plan.strategy, 'direct-file');
});
