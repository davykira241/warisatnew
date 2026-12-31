'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { FilmSiteDownloadCapture } = require('./film-site-download-capture.cjs');

class FakeDownloadItem extends EventEmitter {
    constructor() {
        super();
        this.paused = false;
        this.resumed = false;
        this.cancelled = false;
        this.filePath = '';
        this.receivedBytes = 0;
        this.totalBytes = 100;
    }
    pause() { this.paused = true; }
    resume() { this.resumed = true; }
    cancel() { this.cancelled = true; }
    setSavePath(value) { this.filePath = value; }
    getFilename() { return 'Film test.mkv'; }
    getMimeType() { return 'application/octet-stream'; }
    getTotalBytes() { return this.totalBytes; }
    getReceivedBytes() { return this.receivedBytes; }
}

test('captures downloads only from the native Films WebContents', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const otherContents = {};
    const errors = [];
    const calls = [];
    const manager = {
        async startExternalDownload(input) {
            calls.push(['start', input.fileName, input.mimeType]);
            return { id: 'native-1', filePath: '/offline/.incoming/native-1/source.mkv' };
        },
        reportExternalDownloadProgress(id, received, total) {
            calls.push(['progress', id, received, total]);
            return true;
        },
        async completeExternalDownload(id) { calls.push(['complete', id]); },
        async failExternalDownload(id, message, cancelled) { calls.push(['fail', id, message, cancelled]); }
    };
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => manager,
        getOfflineAccess: async () => ({ allowed: true }),
        onError: error => errors.push(error)
    });
    capture.attach(session);

    const ignored = new FakeDownloadItem();
    session.emit('will-download', {}, ignored, otherContents);
    assert.equal(ignored.paused, false);
    assert.equal(calls.length, 0);

    const item = new FakeDownloadItem();
    session.emit('will-download', {}, item, filmContents);
    assert.equal(item.paused, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.filePath, '/offline/.incoming/native-1/source.mkv');
    assert.equal(item.resumed, true);

    item.receivedBytes = 65;
    item.emit('updated', {}, 'progressing');
    item.emit('done', {}, 'completed');
    await new Promise(resolve => setImmediate(resolve));

    assert.ok(calls.some(call => call[0] === 'progress' && call[2] === 65));
    assert.ok(calls.some(call => call[0] === 'complete' && call[1] === 'native-1'));
    assert.equal(errors.length, 0);
    capture.dispose();
    assert.equal(session.listenerCount('will-download'), 0);
});

test('cancels a site download when offline entitlement is unavailable', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const errors = [];
    const item = new FakeDownloadItem();
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => {
            throw new Error('The manager must not be called.');
        },
        getOfflineAccess: async () => ({ allowed: false, reason: 'expired' }),
        onError: error => errors.push(error)
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.cancelled, true);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /abonnement/);
    capture.dispose();
});

test('cancels an unsupported native download and reports a recoverable error', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const errors = [];
    const item = new FakeDownloadItem();
    item.getFilename = () => 'readme.html';
    item.getMimeType = () => 'text/html';
    const manager = {
        async startExternalDownload() {
            throw new Error('format non pris en charge');
        }
    };
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => manager,
        getOfflineAccess: async () => ({ allowed: true }),
        onError: error => errors.push(error)
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.cancelled, true);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /format non pris en charge/);
    capture.dispose();
});
