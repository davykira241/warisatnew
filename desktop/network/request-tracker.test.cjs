const test = require('node:test');
const assert = require('node:assert/strict');
const { RequestTracker, selectSafeResponseHeaders } = require('./request-tracker.cjs');

test('retains the actual media frame URL separately from its containing page URL', () => {
    const tracker = new RequestTracker();
    const entry = tracker.recordRequest({
        requestId: 'request-1',
        frameId: 'frame-1',
        type: 'Media',
        request: {
            url: 'https://cdn.example/video.mp4',
            headers: { Referer: 'https://player.example/watch' }
        }
    }, 'https://films.example/home', 'https://player.example/embed/movie');

    assert.equal(entry.pageUrl, 'https://films.example/home');
    assert.equal(entry.frameUrl, 'https://player.example/embed/movie');
});

test('captures safe filename metadata but never stores credentials or cookies', () => {
    const tracker = new RequestTracker();
    tracker.recordRequest({
        requestId: 'request-2',
        frameId: 'frame-2',
        type: 'Media',
        request: {
            url: 'https://cdn.example/get.php?token=private',
            headers: {
                Referer: 'https://player.example/watch',
                Authorization: 'Bearer secret',
                Cookie: 'session=secret'
            }
        }
    }, 'https://films.example/watch', 'https://player.example/watch');

    const entry = tracker.recordResponse({
        requestId: 'request-2',
        response: {
            status: 200,
            url: 'https://cdn.example/get.php?token=private',
            mimeType: 'video/mp4',
            headers: {
                'Content-Disposition': "attachment; filename*=UTF-8''My%20Film.mp4",
                'Set-Cookie': 'secret=value',
                Authorization: 'Bearer secret'
            }
        }
    });

    assert.equal(entry.responseUrl, 'https://cdn.example/get.php?token=private');
    assert.equal(
        entry.responseHeaders['content-disposition'],
        "attachment; filename*=UTF-8''My%20Film.mp4"
    );
    assert.deepEqual(Object.keys(entry.responseHeaders), ['content-disposition']);
    assert.equal(entry.headers.authorization, undefined);
    assert.equal(entry.headers.cookie, undefined);
    assert.deepEqual(selectSafeResponseHeaders({ 'Set-Cookie': 'secret' }), {});
});


test('classifies opaque download endpoints using Content-Disposition without retaining unsafe headers', () => {
    const tracker = new RequestTracker();
    tracker.recordRequest({
        requestId: 'opaque-download',
        type: 'Fetch',
        request: {
            url: 'https://cdn.example/download.php?id=42',
            headers: { Referer: 'https://films.example/watch', Cookie: 'secret=1' }
        }
    }, 'https://films.example/watch', 'https://films.example/watch');
    const entry = tracker.recordResponse({
        requestId: 'opaque-download',
        response: {
            status: 200,
            mimeType: 'application/octet-stream',
            headers: {
                'Content-Disposition': "attachment; filename*=UTF-8''Le%20Film.mkv",
                'Set-Cookie': 'secret=2',
                Authorization: 'Bearer private'
            }
        }
    });
    assert.deepEqual(tracker.classify(entry), { type: 'mkv', extension: 'mkv' });
    assert.deepEqual(Object.keys(entry.responseHeaders), ['content-disposition']);
    assert.equal(JSON.stringify(entry).includes('secret=2'), false);
});
