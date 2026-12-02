const test = require('node:test');
const assert = require('node:assert/strict');
const { getAllowedStreamHeaders, createMpvConfig } = require('./stream-headers.cjs');
const { getCookiesForStream, serializeNetscapeCookies } = require('./cookie-manager.cjs');
const { isPrivateAddress } = require('./stream-proxy.cjs');

test('allows only validated, non-sensitive playback headers', () => {
    const headers = getAllowedStreamHeaders({
        Origin: 'https://player.example/path',
        Referer: 'https://player.example/watch?session=needed',
        'User-Agent': 'Warisat Player',
        Authorization: 'Bearer secret',
        Cookie: 'session=secret',
        'X-Injected': 'value\r\n--no-config'
    });
    assert.deepEqual(headers, {
        origin: 'https://player.example',
        referer: 'https://player.example/watch?session=needed',
        'user-agent': 'Warisat Player'
    });
    assert.equal(
        getAllowedStreamHeaders({ referer: 'https://user:pass@player.example/watch' }).referer,
        'https://player.example/watch'
    );
    const config = createMpvConfig({ ...headers, Authorization: 'Bearer secret' }, '/tmp/cookies.txt');
    assert.match(config, /referrer=/);
    assert.match(config, /cookies=yes/);
    assert.equal(config.includes('Bearer secret'), false);
    assert.equal(config.includes('user:pass@'), false);
    assert.equal(createMpvConfig({ 'User-Agent': 'safe\nvo=null' }, null), '');
});

test('serializes only cookies returned for the requested host', async () => {
    const cookies = [
        { domain: '.media.example', path: '/', name: 'sid', value: 'value', secure: true, httpOnly: true },
        { domain: 'other.example', path: '/', name: 'other', value: 'private' }
    ];
    const electronSession = { cookies: { get: async () => cookies } };
    const scoped = await getCookiesForStream(electronSession, 'https://media.example/live.m3u8');
    assert.equal(scoped.length, 1);
    const serialized = serializeNetscapeCookies(scoped);
    assert.match(serialized, /#HttpOnly_\.media\.example/);
    assert.match(serialized, /\tsid\tvalue/);
    assert.equal(serialized.includes('private'), false);
});

test('proxy rejects loopback and link-local destinations', () => {
    assert.equal(isPrivateAddress('127.0.0.1'), true);
    assert.equal(isPrivateAddress('169.254.10.20'), true);
    assert.equal(isPrivateAddress('192.168.1.20'), true);
    assert.equal(isPrivateAddress('10.0.0.5'), true);
    assert.equal(isPrivateAddress('::1'), true);
});
