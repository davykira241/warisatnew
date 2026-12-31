const test = require('node:test');
const assert = require('node:assert/strict');
const { MediaDetector, maskUrl } = require('./media-detector.cjs');

test('retains MIME and resource metadata internally while masking signed URLs', () => {
    const emitted = [];
    const detector = new MediaDetector({ onDetected: value => emitted.push(value) });
    const id = detector.offer({
        url: 'https://cdn.example/live.m3u8?token=secret',
        pageUrl: 'https://player.example/watch',
        mimeType: 'application/vnd.apple.mpegurl',
        resourceType: 'Media',
        headers: { referer: 'https://player.example/watch' },
        blockedReason: 'network-error'
    }, { type: 'hls' });

    const stored = detector.get(id);
    assert.equal(stored.mimeType, 'application/vnd.apple.mpegurl');
    assert.equal(stored.resourceType, 'Media');
    assert.equal(stored.url.includes('token=secret'), true);
    assert.equal(emitted[0].mimeType, 'application/vnd.apple.mpegurl');
    assert.equal(emitted[0].resourceType, 'Media');
    assert.equal(emitted[0].url.includes('token=secret'), false);
    assert.equal(maskUrl(stored.url).includes('token=secret'), false);
});
