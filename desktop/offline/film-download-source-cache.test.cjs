'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FilmDownloadSourceCache } = require('./film-download-source-cache.cjs');

const projectRoot = path.resolve(__dirname, '../..');

test('keeps only the original validated Films source in a bounded in-memory cache', () => {
    let now = 1000;
    const cache = new FilmDownloadSourceCache({ maxEntries: 2, ttlMs: 5000, now: () => now });
    const first = {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        url: 'https://cdn.example/movie.mp4?signature=private',
        mimeType: 'video/mp4',
        headers: { referer: 'https://films.example/watch' }
    };

    assert.equal(cache.remember(first), true);
    assert.equal(cache.size, 1);
    first.headers.referer = 'https://changed.example/';
    const saved = cache.get(first.id);
    assert.equal(saved.url, 'https://cdn.example/movie.mp4?signature=private');
    assert.equal(saved.headers.referer, 'https://films.example/watch');
    saved.headers.referer = 'https://renderer-changed.example/';
    assert.equal(cache.get(first.id).headers.referer, 'https://films.example/watch');

    assert.equal(cache.remember({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        url: 'https://cdn.example/second.m3u8'
    }), true);
    assert.equal(cache.remember({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        url: 'https://cdn.example/third.mp4'
    }), true);
    assert.equal(cache.size, 2);
    assert.equal(cache.get(first.id), null, 'the oldest entry is evicted when capacity is exceeded');
    now += 5001;
    assert.equal(cache.size, 0, 'entries expire after the fixed TTL');
});

test('rejects malformed IDs, non-HTTP URLs and non-source values', () => {
    const cache = new FilmDownloadSourceCache();
    assert.equal(cache.remember(null), false);
    assert.equal(cache.remember({ id: 'not-an-id', url: 'https://cdn.example/movie.mp4' }), false);
    assert.equal(cache.remember({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        url: 'file:///C:/video.mp4'
    }), false);
    assert.equal(cache.size, 0);
});

test('main process stores detected Films sources internally and never accepts renderer URLs', () => {
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    const callback = main.match(/onMediaDetected: stream => \{[\s\S]*?\n                \},/);
    assert.ok(callback, 'the native Films monitor must register its detected source');
    assert.match(callback[0], /filmMonitor\?\.detector\?\.get\(stream\.id\)/);
    assert.match(callback[0], /filmDownloadSourceCache\.remember\(fullStream\)/);
    assert.match(main, /filmDownloadSourceCache\.get\(streamId\) \|\| filmMonitor\?\.detector\?\.get\(streamId\)/);
    assert.doesNotMatch(main, /offline:start-download'[^\n]*url/);
});


test('returns only recent candidates from the same native player frame and page', () => {
    let now=100000;
    const cache=new FilmDownloadSourceCache({ttlMs:600000,now:()=>now});
    const stream=(id,frameKey,pageUrl,timestamp)=>({
        id,url:'https://cdn.example/'+id+'.m3u8',frameKey,pageUrl,timestamp,
        mimeType:'application/vnd.apple.mpegurl'
    });
    const a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const otherFrame='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const otherPage='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    cache.remember(stream(a,'target-1:frame-1','https://films.example/watch/42',now));
    cache.remember(stream(b,'target-1:frame-1','https://films.example/watch/42',now+1000));
    cache.remember(stream(otherFrame,'target-2:frame-1','https://films.example/watch/42',now+1000));
    cache.remember(stream(otherPage,'target-1:frame-1','https://films.example/watch/43',now+1000));
    const related=cache.getRelatedCandidates(a);
    assert.deepEqual(related.map(item=>item.id).sort(),[a,b].sort());
});

test('always includes the selected stream when other related entries are outside the grouping window', () => {
    const now=100000;
    const cache=new FilmDownloadSourceCache({ttlMs:600000,now:()=>now});
    const id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    cache.remember({
        id,url:'https://cdn.example/old.m3u8',
        frameKey:'target:frame',pageUrl:'https://films.example/watch/old',timestamp:now-100000
    });
    assert.deepEqual(cache.getRelatedCandidates(id).map(item=>item.id),[id]);
});


test('routes selected Films source IDs through server-side playlist inspection and local AI ranking', () => {
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    assert.match(main, /filmDownloadSourceCache\.getRelatedCandidates\(streamId\)/);
    assert.match(main, /offlineDownloadManager\.inspectDownloadSources\(candidates\)/);
    assert.match(main, /mediaAiEngine\.planDownloadSources\(inspected\)/);
    assert.match(main, /offlineDownloadManager\.startDownload\(\{\s*stream: selected/s);
    assert.doesNotMatch(main, /offline:start-download'[^\n]*url/);
});
