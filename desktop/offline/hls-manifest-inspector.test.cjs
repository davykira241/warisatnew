'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    inspectHlsManifest,
    isCompleteVodPlaylist
} = require('./hls-manifest-inspector.cjs');

test('recognizes an HLS master playlist with separate audio and video variants', () => {
    const playlist = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Français",DEFAULT=YES,URI="http://127.0.0.1:43000/s/audio"',
        '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="audio"',
        'http://127.0.0.1:43000/s/video'
    ].join('\n');
    const result = inspectHlsManifest(playlist);
    assert.equal(result.valid, true);
    assert.equal(result.isMaster, true);
    assert.equal(result.variantEntries.length, 1);
    assert.equal(result.variantEntries[0].videoLikely, true);
    assert.equal(result.audioRenditions.length, 1);
    assert.equal(result.hasSeparateAudio, true);
    assert.equal(isCompleteVodPlaylist(result), false);
});

test('recognizes a complete VOD media playlist', () => {
    const playlist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:10',
        '#EXTINF:9.5,',
        'segment-1.ts',
        '#EXTINF:8.2,',
        'segment-2.ts',
        '#EXT-X-ENDLIST'
    ].join('\n');
    const result = inspectHlsManifest(playlist);
    assert.equal(result.valid, true);
    assert.equal(result.isMaster, false);
    assert.equal(result.segmentCount, 2);
    assert.equal(isCompleteVodPlaylist(result), true);
});

test('does not accept a live or incomplete HLS media playlist as a finished film', () => {
    const result = inspectHlsManifest(['#EXTM3U', '#EXTINF:8,', 'segment.ts'].join('\n'));
    assert.equal(result.hasEndList, false);
    assert.equal(isCompleteVodPlaylist(result), false);
});

test('marks encrypted HLS playlists as protected and does not accept them for download', () => {
    const playlist = [
        '#EXTM3U',
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
        '#EXTINF:8,',
        'segment.ts',
        '#EXT-X-ENDLIST'
    ].join('\n');
    const result = inspectHlsManifest(playlist);
    assert.equal(result.hasEncryption, true);
    assert.equal(result.isCompleteVodMedia, false);
    assert.equal(isCompleteVodPlaylist(result), false);
});

test('rejects invalid or oversized playlist text', () => {
    assert.equal(inspectHlsManifest('<html>not a playlist</html>').valid, false);
    assert.equal(inspectHlsManifest('#EXTM3U\n' + 'x'.repeat(520 * 1024)).valid, false);
});

test('does not rank an audio-only HLS variant as a video variant', () => {
    const result = inspectHlsManifest([
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"',
        'audio.m3u8'
    ].join('\n'));
    assert.equal(result.variantEntries[0].videoLikely, false);
});
