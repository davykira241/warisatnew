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
        startExternalDownload(input) {
            calls.push(['start', input.fileName, input.mimeType, input.contentDisposition]);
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

test('récupère les métadonnées de la page Films sans bloquer le téléchargement', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const item = new FakeDownloadItem();
    const metadata = { title: 'Film test', overview: 'Synopsis', posterUrl: 'https://cdn.films.example/poster.jpg' };
    const stored = [];
    const manager = {
        startExternalDownload: () => ({ id: 'metadata-1', filePath: '/offline/.incoming/metadata-1/source.mkv' }),
        setDownloadMetadata: async (id, value) => stored.push({ id, value }),
        reportExternalDownloadProgress: () => true,
        async completeExternalDownload() {},
        async failExternalDownload() {}
    };
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => manager,
        getOfflineAccess: async () => ({ allowed: true }),
        getFilmMetadata: async contents => {
            assert.equal(contents, filmContents);
            return metadata;
        }
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.resumed, true);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, 'metadata-1');
    assert.deepEqual(stored[0].value, metadata);
    capture.dispose();
});

test('cancels a site download when offline entitlement is unavailable', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const errors = [];
    const item = new FakeDownloadItem();
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => ({
            startExternalDownload: () => ({ id: 'denied-1', filePath: '/offline/.incoming/denied-1/source.mkv' }),
            failExternalDownload: async (id, message) => errors.push({ id, message })
        }),
        getOfflineAccess: async () => ({ allowed: false, reason: 'expired' }),
        onError: error => errors.push(error)
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.cancelled, true);
    assert.equal(errors.length, 2);
    assert.match(errors[1].message, /abonnement/);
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
        startExternalDownload() {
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


test('le gestionnaire initialise sa mémoire de liens signés sans persister les jetons', () => {
    const capture = new FilmSiteDownloadCapture();
    assert.ok(capture.pendingSignedDownloads instanceof Map);
    capture.dispose();
    assert.equal(capture.pendingSignedDownloads.size, 0);
});

test('un HTTP 403 ou 410 sur une URL signée signale une expiration sans exposer son jeton', () => {
    const errors = [];
    const capture = new FilmSiteDownloadCapture({ onError: error => errors.push(error) });
    const url = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&r=1048576&t=g&s=very-secret-token&fn=';
    assert.equal(capture.trackSignedDownload(url), true);
    assert.equal(capture.handleRequestCompleted({ url, statusCode: 403 }), true);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'token-expired');
    assert.match(errors[0].message, /recliquez sur SD\/HD/);
    assert.doesNotMatch(errors[0].message, /very-secret-token/);
    assert.equal(capture.trackSignedDownload(url), true);
    assert.equal(capture.handleRequestCompleted({ url, statusCode: 410 }), true);
    assert.equal(errors.length, 2);
    capture.dispose();
});

test('les en-têtes HTTP 403/410 annulent le téléchargement signé avant sauvegarde', () => {
    const errors = [];
    const capture = new FilmSiteDownloadCapture({ onError: error => errors.push(error) });
    const url = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&s=secret-token';
    assert.equal(capture.trackSignedDownload(url), true);
    assert.deepEqual(capture.handleResponseHeaders({ url, statusCode: 403 }), { cancel: true });
    assert.equal(errors[0].code, 'token-expired');
    assert.doesNotMatch(errors[0].message, /secret-token/);
    assert.equal(capture.handleRequestCompleted({ url, statusCode: 403 }), false);
    capture.dispose();
});

test('une réponse 200/206 clôt le suivi du lien signé sans erreur', () => {
    const errors = [];
    const capture = new FilmSiteDownloadCapture({ onError: error => errors.push(error) });
    const url = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&s=signature';
    assert.equal(capture.trackSignedDownload(url), true);
    assert.equal(capture.handleRequestCompleted({ url, statusCode: 206 }), true);
    assert.equal(capture.handleRequestCompleted({ url, statusCode: 403 }), false);
    assert.deepEqual(errors, []);
    capture.dispose();
});

test('wires the native Films download capture into Electron session and the Offline notification channel', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.resolve(__dirname, '../..');
    const main = fs.readFileSync(path.join(root, 'desktop/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'desktop/preload.cjs'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert.match(main, /new FilmSiteDownloadCapture/);
    assert.match(main, /filmSiteDownloadCapture\?\.attach\(webContents\.session\)/);
    assert.doesNotMatch(main, /filmSiteDownloadCapture\.attach\(browserSession\)/);
    assert.match(main, /webContents\.downloadURL\(rawUrl/);
    assert.match(main, /ipcMain\.handle\('offline:get-film-page-metadata'/);
    assert.match(main, /ipcMain\.handle\('offline:update-metadata'/);
    assert.match(preload, /getCurrentFilmMetadata:/);
    assert.match(preload, /updateOfflineDownloadMetadata:/);
    assert.match(main, /signedFilmDownload = isSignedFilmDownloadUrl\(details\.url\)/);
    assert.match(main, /signedFilmDownload\s*\?\s*\{ requestHeaders: details\.requestHeaders \}/);
    assert.match(main, /isSignedFilmDownloadUrl\(rawUrl\)/);
    assert.match(main, /getFilmsWebContents:\s*\(\)\s*=>\s*filmViewManager\?\.webContents/);
    assert.match(main, /filmDownloadSourceCache\.getRelatedCandidates\(streamId\)/);
    assert.match(main, /offlineDownloadManager\.inspectDownloadSources\(candidates\)/);
    assert.match(main, /mediaAiEngine\.planDownloadSources\(inspected\)/);
    assert.match(preload, /onOfflineDownloadError:\s*callback\s*=>\s*subscribe\('offline:download-error'/);
    assert.match(html, /onOfflineDownloadError\(error\s*=>/);
});


test('sets the Offline save path synchronously inside will-download before entitlement finishes', () => {
    const session = new EventEmitter();
    const filmContents = {};
    const item = new FakeDownloadItem();
    let resolveAccess;
    const access = new Promise(resolve => { resolveAccess = resolve; });
    const calls = [];
    const manager = {
        startExternalDownload() {
            calls.push('reserve');
            return { id: 'native-sync', filePath: '/offline/.incoming/native-sync/source.mkv' };
        },
        reportExternalDownloadProgress() { return true; },
        async completeExternalDownload() {},
        async failExternalDownload() {}
    };
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => manager,
        getOfflineAccess: () => access
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    assert.deepEqual(calls, ['reserve']);
    assert.equal(item.paused, true);
    assert.equal(item.filePath, '/offline/.incoming/native-sync/source.mkv');
    assert.equal(item.resumed, false);
    resolveAccess({ allowed: true });
    return new Promise(resolve => setImmediate(() => {
        assert.equal(item.resumed, true);
        capture.dispose();
        resolve();
    }));
});


test('cleans the reserved Offline item if Electron refuses the save path', async () => {
    const session = new EventEmitter();
    const filmContents = {};
    const item = new FakeDownloadItem();
    item.setSavePath = () => { throw new Error('save path refused'); };
    const errors = [];
    const failed = [];
    const manager = {
        startExternalDownload() { return { id: 'native-save-fail', filePath: '/offline/source.mkv' }; },
        async failExternalDownload(id, message) { failed.push({ id, message }); }
    };
    const capture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmContents,
        getDownloadManager: () => manager,
        onError: error => errors.push(error)
    });
    capture.attach(session);
    session.emit('will-download', {}, item, filmContents);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(item.cancelled, true);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, 'native-save-fail');
    assert.equal(errors.length, 1);
    capture.dispose();
});
