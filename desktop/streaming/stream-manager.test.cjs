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
