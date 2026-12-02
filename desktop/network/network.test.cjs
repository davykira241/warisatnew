const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { classifyMediaResource, isPlayableMedia } = require('./stream-classifier.cjs');
const { FrameManager } = require('./frame-manager.cjs');
const { RequestTracker } = require('./request-tracker.cjs');
const { DevtoolsMonitor } = require('./devtools-monitor.cjs');

test('classifies media manifests, direct files, and media segments', () => {
    assert.equal(classifyMediaResource('https://cdn.example/live.m3u8?sig=x').type, 'hls');
    assert.equal(classifyMediaResource('https://cdn.example/manifest.mpd').type, 'dash');
    assert.equal(classifyMediaResource('https://cdn.example/movie.mp4').type, 'mp4');
    assert.equal(classifyMediaResource('https://cdn.example/movie.m4v').type, 'm4v');
    assert.equal(classifyMediaResource('https://cdn.example/movie.webm').type, 'webm');
    assert.equal(classifyMediaResource('https://cdn.example/movie.mov').type, 'mov');
    assert.equal(classifyMediaResource('https://cdn.example/movie.mkv').type, 'mkv');
    assert.equal(classifyMediaResource('https://cdn.example/segment.ts', '', 'Media').type, 'mpeg-ts');
    assert.equal(classifyMediaResource('https://cdn.example/chunk.m4s').type, 'segment');
    assert.equal(isPlayableMedia({ type: 'segment' }), false);
});

test('ignores resources identifiable as images, scripts, stylesheets, or invalid URLs', () => {
    assert.equal(classifyMediaResource('https://cdn.example/file.mp4', 'image/jpeg'), null);
    assert.equal(classifyMediaResource('https://cdn.example/file.mp4', '', 'Script'), null);
    assert.equal(classifyMediaResource('https://cdn.example/file.js'), null);
    assert.equal(classifyMediaResource('javascript:alert(1)'), null);
});

test('tracks frame origins and only forwards non-sensitive request headers', () => {
    const frames = new FrameManager();
    frames.update({ id: 'root', url: 'https://site.example/watch' });
    frames.update({ id: 'child', parentId: 'root', url: 'https://player.example/embed' });
    frames.update({ id: 'oopif-root', url: 'https://player.example/oopif' }, {
        rootSession: false,
        fallbackPageUrl: 'https://site.example/watch'
    });
    assert.equal(frames.getPageUrl('child'), 'https://site.example/watch');
    assert.equal(frames.getPageUrl('oopif-root'), 'https://site.example/watch');

    const tracker = new RequestTracker();
    const entry = tracker.recordRequest({
        requestId: '1',
        request: {
            url: 'http://cdn.example/video.mp4?token=hidden',
            headers: {
                Referer: 'https://player.example/watch',
                Origin: 'https://player.example',
                'User-Agent': 'Browser',
                Authorization: 'Bearer secret',
                Cookie: 'private=secret'
            }
        },
        frameId: 'child',
        type: 'Media'
    }, frames.getPageUrl('child'));
    assert.equal(entry.pageUrl, 'https://site.example/watch');
    assert.deepEqual(entry.headers, {
        referer: 'https://player.example/watch',
        origin: 'https://player.example',
        'user-agent': 'Browser'
    });
});

test('detects a mixed-content video failure without exposing signed parameters', () => {
    const detected = [];
    const webContents = {
        isDestroyed: () => false,
        getURL: () => 'https://site.example/watch'
    };
    const monitor = new DevtoolsMonitor(webContents, { onMediaDetected: item => detected.push(item) });
    monitor.handleProtocolMessage('Network.requestWillBeSent', {
        requestId: 'request-1',
        frameId: 'frame-1',
        type: 'Media',
        request: {
            url: 'http://cdn.example/live.m3u8?token=do-not-show',
            headers: { Referer: 'https://site.example/watch', Authorization: 'secret' }
        }
    }, 'target-session');
    monitor.handleProtocolMessage('Network.loadingFailed', {
        requestId: 'request-1',
        blockedReason: 'mixed-content'
    }, 'target-session');

    assert.equal(detected.length, 1);
    assert.equal(detected[0].type, 'hls');
    assert.equal(detected[0].blockedReason, 'mixed-content');
    assert.equal(detected[0].url, 'http://cdn.example/live.m3u8');
    assert.equal(JSON.stringify(detected).includes('do-not-show'), false);
    assert.equal(monitor.detector.get(detected[0].id).headers.authorization, undefined);
});

test('CDP request IDs from separate targets do not overwrite each other', () => {
    const detected = [];
    const monitor = new DevtoolsMonitor({ isDestroyed: () => false, getURL: () => 'https://site.example' }, {
        onMediaDetected: item => detected.push(item)
    });
    const request = (sessionId, url) => monitor.handleProtocolMessage('Network.requestWillBeSent', {
        requestId: 'same-id',
        frameId: sessionId,
        type: 'Media',
        request: { url }
    }, sessionId);
    request('first', 'http://one.example/a.mp4');
    request('second', 'http://two.example/b.mp4');
    monitor.handleProtocolMessage('Network.loadingFailed', {
        requestId: 'same-id',
        blockedReason: 'mixed-content'
    }, 'first');
    assert.equal(detected.length, 1);
    assert.match(detected[0].url, /one\.example/);
});

test('attaches Network monitoring to auto-attached child targets', async () => {
    const calls = [];
    class FakeDebugger extends EventEmitter {
        attached = false;

        isAttached() {
            return this.attached;
        }

        attach() {
            this.attached = true;
        }

        detach() {
            this.attached = false;
        }

        sendCommand(method, params, sessionId) {
            calls.push({ method, params, sessionId });
            if (method === 'Page.getFrameTree') {
                return Promise.resolve({ frameTree: { frame: { id: 'root', url: 'https://site.example' } } });
            }
            return Promise.resolve({});
        }
    }

    const debuggerApi = new FakeDebugger();
    const webContents = {
        debugger: debuggerApi,
        isDestroyed: () => false,
        getURL: () => 'https://site.example'
    };
    const monitor = new DevtoolsMonitor(webContents);
    await monitor.attach();
    const autoAttach = calls.find(call => call.method === 'Target.setAutoAttach');
    assert.equal(autoAttach.params.autoAttach, true);
    assert.equal(autoAttach.params.flatten, true);

    debuggerApi.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'child-session' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.some(call => call.method === 'Network.enable' && call.sessionId === 'child-session'), true);
    assert.equal(calls.some(call => call.method === 'Target.setAutoAttach' && call.sessionId === 'child-session'), true);
    monitor.detach();
    assert.equal(debuggerApi.isAttached(), false);
});
