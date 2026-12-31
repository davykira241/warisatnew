const test = require('node:test');
const assert = require('node:assert/strict');
const { StreamManager } = require('./stream-manager.cjs');

test('plays detected streams with scoped session cookies and safe headers', async () => {
    const calls = [];
    const electronSession = {
        cookies: {
            get: async ({ url }) => {
                assert.equal(url, 'https://media.example/live.m3u8');
                return [{ domain: 'media.example', path: '/', name: 'sid', value: 'session' }];
            }
        }
    };
    const manager = new StreamManager({
        mpvManager: { play: async value => calls.push(value) },
        electronSession
    });

    await manager.playDetected({
        url: 'https://media.example/live.m3u8?signature=keep',
        headers: { referer: 'https://player.example/watch' }
    });
    assert.equal(calls[0].url, 'https://media.example/live.m3u8?signature=keep');
    assert.equal(calls[0].cookies[0].name, 'sid');
    assert.equal(calls[0].headers.referer, 'https://player.example/watch');
});

test('reports unavailable session cookies without attempting playback', async () => {
    let played = false;
    const manager = new StreamManager({
        mpvManager: { play: async () => { played = true; } },
        electronSession: { cookies: { get: async () => { throw new Error('cookie store unavailable'); } } }
    });
    await assert.rejects(manager.playDetected({
        url: 'https://media.example/video.mp4',
        headers: {}
    }), /informations de session nécessaires/);
    assert.equal(played, false);
});

test('prepares HLS browser playback through the local proxy with scoped cookies', async () => {
    let proxyInput = null;
    const electronSession = {
        cookies: {
            get: async ({ url }) => {
                assert.equal(url, 'https://media.example/live.m3u8');
                return [
                    { domain: '.example', path: '/', name: 'sid', value: 'secret-session', secure: true },
                    { domain: 'other.example', path: '/', name: 'other', value: 'not-for-this-host' }
                ];
            }
        }
    };
    const streamProxy = {
        port: 42000,
        createStreamUrl: value => {
            proxyInput = value;
            return 'http://127.0.0.1:42000/s/opaque-token';
        }
    };
    const manager = new StreamManager({
        mpvManager: { play: async () => ({ success: true }) },
        electronSession,
        streamProxy
    });
    const prepared = await manager.prepareBrowserPlayback(
        'https://media.example/live.m3u8?signature=private',
        { mimeType: 'application/vnd.apple.mpegurl' }
    );
    assert.deepEqual(prepared, { url: 'http://127.0.0.1:42000/s/opaque-token', proxied: true });
    assert.equal(proxyInput.url, 'https://media.example/live.m3u8?signature=private');
    assert.equal(proxyInput.cookies.length, 1);
    assert.equal(proxyInput.cookies[0].name, 'sid');
});

test('uses direct HTTPS for ordinary MP4 but proxies insecure HTTP', async () => {
    let proxyCalls = 0;
    const manager = new StreamManager({
        mpvManager: { play: async () => ({ success: true }) },
        electronSession: { cookies: { get: async () => [] } },
        streamProxy: {
            port: 42000,
            createStreamUrl: ({ url }) => {
                proxyCalls += 1;
                return 'http://127.0.0.1:42000/s/token-' + proxyCalls;
            }
        }
    });
    const direct = await manager.prepareBrowserPlayback('https://cdn.example/movie.mp4');
    assert.deepEqual(direct, { url: 'https://cdn.example/movie.mp4', proxied: false });
    const proxied = await manager.prepareBrowserPlayback('http://cdn.example/movie.mp4');
    assert.equal(proxied.proxied, true);
    assert.equal(proxied.url, 'http://127.0.0.1:42000/s/token-1');
    assert.equal(proxyCalls, 1);
});

test('does not silently use a direct HLS URL when the local proxy is unavailable', async () => {
    const manager = new StreamManager({
        mpvManager: { play: async () => ({ success: true }) },
        electronSession: { cookies: { get: async () => [] } }
    });
    await assert.rejects(
        manager.prepareBrowserPlayback('https://cdn.example/live.m3u8'),
        /proxy média local est indisponible/
    );
});

test('passes a requested longer proxy session lifetime for offline preparation', async () => {
    let proxyInput = null;
    const manager = new StreamManager({
        mpvManager: { play: async () => ({ success: true }) },
        electronSession: { cookies: { get: async () => [] } },
        streamProxy: {
            port: 42000,
            createStreamUrl: input => {
                proxyInput = input;
                return 'http://127.0.0.1:42000/s/offline-token';
            }
        }
    });
    const prepared = await manager.prepareBrowserPlayback('https://cdn.example/movie.mp4', {
        forceProxy: true,
        sessionTtlMs: 12 * 60 * 60 * 1000
    });
    assert.equal(prepared.proxied, true);
    assert.equal(proxyInput.ttlMs, 12 * 60 * 60 * 1000);
});
