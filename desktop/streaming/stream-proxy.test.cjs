const test = require('node:test');
const assert = require('node:assert/strict');
const {
    StreamProxy,
    isPrivateAddress,
    rewriteHlsManifest,
    normalizeCookieJar,
    getCookieHeaderForTarget,
    corsHeaders
} = require('./stream-proxy.cjs');

test('rejects private IPv4, IPv6 and IPv4-mapped IPv6 targets', () => {
    for (const address of [
        '0.0.0.0', '10.0.0.1', '127.0.0.1', '100.64.0.1', '169.254.2.1',
        '172.16.0.1', '192.168.1.1', '192.0.0.8', '198.18.0.1', '224.0.0.1',
        '::', '::1', 'fc00::1', 'fd00::1', 'fe80::1', 'ff02::1', '64:ff9b::808:808',
        '::ffff:127.0.0.1', '::ffff:7f00:1', '::192.168.1.1'
    ]) {
        assert.equal(isPrivateAddress(address), true, address);
    }
    assert.equal(isPrivateAddress('8.8.8.8'), false);
    assert.equal(isPrivateAddress('2606:4700:4700::1111'), false);
});

test('rewrites relative HLS segments, variant playlists and encryption keys', () => {
    const manifest = [
        '#EXTM3U',
        '#EXT-X-KEY:METHOD=AES-128,URI="../keys/key.bin?sig=abc"',
        '#EXT-X-MAP:URI="init.mp4"',
        'segments/001.ts?token=secret',
        '#EXT-X-STREAM-INF:BANDWIDTH=1000000',
        '../variants/720/index.m3u8'
    ].join('\n');
    const rewritten = rewriteHlsManifest(manifest, 'https://cdn.example/master/index.m3u8', url =>
        'http://127.0.0.1:44000/s/child-' + Buffer.from(url).toString('base64url')
    );
    assert.equal(rewritten.includes('https://cdn.example'), false);
    assert.equal(rewritten.includes('token=secret'), false);
    assert.equal(rewritten.includes('sig=abc'), false);
    assert.match(rewritten, /URI="http:\/\/127\.0\.0\.1:44000\/s\//);
    assert.match(rewritten, /http:\/\/127\.0\.0\.1:44000\/s\//);
});

test('filters cookies by target domain, path, secure flag and expiry', () => {
    const jar = normalizeCookieJar([
        { domain: '.example.com', path: '/', name: 'root', value: 'r', secure: true },
        { domain: 'media.example.com', path: '/video', name: 'media', value: 'm', secure: true },
        { domain: 'other.example.com', path: '/', name: 'other', value: 'x' },
        { domain: 'media.example.com', path: '/', name: 'expired', value: 'x', expirationDate: 1 },
        { domain: 'media.example.com', path: '/', name: 'bad;name', value: 'x' },
        { domain: 'media.example.com', path: '/', name: 'host-only', value: 'h', secure: true }
    ]);
    const session = { cookieJar: jar };
    const secure = getCookieHeaderForTarget(session, new URL('https://media.example.com/video/movie.m3u8'));
    assert.equal(secure, 'media=m; root=r; host-only=h');
    const insecure = getCookieHeaderForTarget(session, new URL('http://media.example.com/video/movie.m3u8'));
    assert.equal(insecure, '');
    const other = getCookieHeaderForTarget(session, new URL('https://other.example.com/'));
    assert.equal(other, 'root=r; other=x');
    const sibling = getCookieHeaderForTarget(session, new URL('https://sub.media.example.com/video/movie.m3u8'));
    assert.equal(sibling, 'root=r');
});

test('proxy links expose an opaque token, not the signed upstream URL', () => {
    const proxy = new StreamProxy();
    proxy.port = 44000;
    const upstream = 'https://cdn.example/live.m3u8?token=private-signature';
    const local = proxy.createStreamUrl({
        url: upstream,
        cookies: [{ domain: 'cdn.example', path: '/', name: 'sid', value: 'secret' }]
    });
    assert.equal(local.startsWith('http://127.0.0.1:44000/s/'), true);
    assert.equal(local.includes('cdn.example'), false);
    assert.equal(local.includes('private-signature'), false);
    const token = local.split('/').at(-1);
    const session = proxy.sessions.get(token);
    assert.equal(session.url, upstream);
    const child = proxy.createNestedStreamUrl(session, 'https://cdn.example/segment.ts?sig=secret');
    assert.equal(child.includes('sig=secret'), false);
    assert.equal(proxy.sessions.size, 2);
    assert.equal(getCookieHeaderForTarget(proxy.sessions.get(child.split('/').at(-1)), new URL('https://cdn.example/segment.ts')), 'sid=secret');
});

test('inherits the extended download lifetime for nested HLS resources', () => {
    const proxy = new StreamProxy({ ttlMs: 1000 });
    proxy.port = 44001;
    const parent = proxy.createSession({
        url: 'https://cdn.example/master.m3u8',
        ttlMs: 60 * 60 * 1000
    });
    const nestedUrl = proxy.createNestedStreamUrl(parent, 'https://cdn.example/segment.ts');
    const child = proxy.sessions.get(nestedUrl.split('/').at(-1));
    assert.equal(parent.ttlMs, 60 * 60 * 1000);
    assert.equal(child.ttlMs, 60 * 60 * 1000);
    assert.ok(child.expiresAt > parent.expiresAt - 1000);
});

test('emits the CORS and range headers required by HLS.js', () => {
    const headers = corsHeaders();
    assert.equal(headers['access-control-allow-origin'], '*');
    assert.match(headers['access-control-expose-headers'], /Content-Range/);
    assert.match(headers['access-control-allow-headers'], /Range/);
});

test('resolves cookies for each proxied host and path without reusing other-host credentials', async () => {
    const lookups = [];
    const proxy = new StreamProxy({
        cookieResolver: async value => {
            const url = new URL(value);
            lookups.push(url.href);
            if (url.hostname === 'segments.example') {
                return [{ domain: 'segments.example', path: '/chunks', name: 'segment', value: 's' }];
            }
            return [{ domain: 'keys.example', path: '/keys', name: 'key', value: 'k' }];
        }
    });
    const session = { cookieJar: [] };
    const segment = await proxy.resolveCookieHeader(session, new URL('https://segments.example/chunks/001.ts'));
    const key = await proxy.resolveCookieHeader(session, new URL('https://keys.example/keys/key.bin'));
    assert.equal(segment, 'segment=s');
    assert.equal(key, 'key=k');
    assert.equal(lookups.length, 2);
});
