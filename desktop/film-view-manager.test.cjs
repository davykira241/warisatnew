'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');

function assertParses(relativePath) {
    const absolutePath = path.join(projectRoot, relativePath);
    const source = fs.readFileSync(absolutePath, 'utf8');

    assert.doesNotThrow(
        () => new vm.Script(source, { filename: relativePath }),
        relativePath + ' doit être un fichier JavaScript valide.'
    );
}

test('les fichiers Electron de la vue Films sont syntaxiquement valides', () => {
    assertParses('desktop/film-view-manager.cjs');
    assertParses('desktop/main.cjs');
    assertParses('desktop/preload.cjs');
});

test('le JavaScript intégré dans index.html est syntaxiquement valide', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const inlineScripts = [
        ...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)
    ];

    assert.ok(inlineScripts.length > 0, 'index.html doit contenir un script intégré.');

    inlineScripts.forEach((match, index) => {
        assert.doesNotThrow(
            () => new vm.Script(match[1], { filename: 'index.html:inline-script-' + (index + 1) }),
            'Le script intégré numéro ' + (index + 1) + ' doit être valide.'
        );
    });
});

test('les fenêtres secondaires ne remplacent jamais le serveur Films, bloqueur activé ou non', () => {
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    const moduleStub = { exports: {} };
    const fakeRequire = id => {
        if (id === 'electron') return { WebContentsView: class WebContentsView {} };
        if (id === 'node:path') return path;
        if (id === './film-download-assistant.cjs') return require(path.join(projectRoot, 'desktop/film-download-assistant.cjs'));
        if (id === './security/url-validator.cjs') return {
            normalizeHttpUrl: value => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
                } catch {
                    return null;
                }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };

    vm.runInNewContext(source, {
        module: moduleStub,
        exports: moduleStub.exports,
        require: fakeRequire,
        console,
        setImmediate,
        URL
    });

    const { FilmViewManager } = moduleStub.exports;
    let blockerEnabled = false;
    const blockedPopups = [];
    const detectedMedia = [];
    let loadAttempts = 0;

    const manager = new FilmViewManager({
        getWindow: () => null,
        partition: 'persist:test',
        shouldBlockPopup: (url, sourceUrl) => {
            blockedPopups.push({ url, sourceUrl, blockerEnabled });
            return blockerEnabled && url.includes('advert');
        },
        onDirectMediaPopup: url => {
            if (!/\.(?:mp4|m3u8)(?:$|[?#])/i.test(url)) return false;
            detectedMedia.push(url);
            return true;
        }
    });

    const contents = {
        getURL: () => 'https://french-stream.net/film/test',
        loadURL: () => {
            loadAttempts += 1;
            return Promise.resolve();
        }
    };

    // Bloqueur désactivé : une popup Google doit être refusée sans remplacer Films.
    let result = manager.handleWindowOpen(contents, {
        url: 'https://www.google.com/',
        referrer: { url: 'https://french-stream.net/film/test' }
    });
    assert.equal(result.action, 'deny');

    // Bloqueur activé : la popup publicitaire reste refusée, même si sa destination
    // n'est pas reconnue par les listes de filtres.
    blockerEnabled = true;
    result = manager.handleWindowOpen(contents, {
        url: 'https://blank-page.example/player',
        referrer: { url: 'https://french-stream.net/film/test' }
    });
    assert.equal(result.action, 'deny');

    // Les fenêtres qui pointent vers un média sont toujours envoyées au détecteur,
    // mais ne remplacent pas non plus la page Films.
    result = manager.handleWindowOpen(contents, {
        url: 'https://cdn.example/video.mp4',
        referrer: { url: 'https://french-stream.net/film/test' }
    });
    assert.equal(result.action, 'deny');
    assert.deepEqual(detectedMedia, ['https://cdn.example/video.mp4']);
    assert.equal(blockedPopups.length, 3);
    assert.equal(loadAttempts, 0);
});

test('le plein écran HTML du serveur Films est relayé à la fenêtre hôte', () => {
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    const moduleStub = { exports: {} };
    const fakeRequire = id => {
        if (id === 'electron') return { WebContentsView: class WebContentsView {} };
        if (id === 'node:path') return path;
        if (id === './film-download-assistant.cjs') return require(path.join(projectRoot, 'desktop/film-download-assistant.cjs'));
        if (id === './security/url-validator.cjs') return {
            normalizeHttpUrl: value => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
                } catch {
                    return null;
                }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };

    vm.runInNewContext(source, {
        module: moduleStub,
        exports: moduleStub.exports,
        require: fakeRequire,
        console,
        setImmediate,
        URL
    });

    const { FilmViewManager } = moduleStub.exports;
    let fullscreen = false;
    const changes = [];
    const hostWindow = {
        isDestroyed: () => false,
        isFullScreen: () => fullscreen,
        setFullScreen: value => {
            fullscreen = value;
            changes.push(value);
        }
    };
    const manager = new FilmViewManager({
        getWindow: () => hostWindow,
        partition: 'persist:test'
    });

    assert.equal(manager.setFilmFullscreen(true), true);
    assert.equal(fullscreen, true);
    assert.equal(manager.setFilmFullscreen(false), true);
    assert.equal(fullscreen, false);
    assert.deepEqual(changes, [true, false]);

    // Si WariSat était déjà en plein écran par son propre bouton,
    // la sortie du plein écran HTML de Films ne doit pas le fermer.
    fullscreen = true;
    const externalFullscreenManager = new FilmViewManager({
        getWindow: () => hostWindow,
        partition: 'persist:test'
    });
    externalFullscreenManager.setFilmFullscreen(true);
    externalFullscreenManager.setFilmFullscreen(false);
    assert.equal(fullscreen, true);
    assert.deepEqual(changes, [true, false]);
});

test('les erreurs ERR_ABORTED de navigations secondaires ne sont pas des pannes Films', () => {
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    const moduleStub = { exports: {} };
    const fakeRequire = id => {
        if (id === 'electron') return { WebContentsView: class WebContentsView {} };
        if (id === 'node:path') return path;
        if (id === './film-download-assistant.cjs') return require(path.join(projectRoot, 'desktop/film-download-assistant.cjs'));
        if (id === './security/url-validator.cjs') return {
            normalizeHttpUrl: value => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
                } catch {
                    return null;
                }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };

    vm.runInNewContext(source, {
        module: moduleStub,
        exports: moduleStub.exports,
        require: fakeRequire,
        console,
        setImmediate
    });

    const { isNavigationAbortedError } = moduleStub.exports;
    assert.equal(isNavigationAbortedError({ message: "ERR_ABORTED (-3) loading 'https://w1fky.com/link2'" }), true);
    assert.equal(isNavigationAbortedError({ errno: -3 }), true);
    assert.equal(isNavigationAbortedError({ message: 'net::ERR_BLOCKED_BY_CLIENT' }), true);
    assert.equal(isNavigationAbortedError({ errno: -20 }), true);
    assert.equal(isNavigationAbortedError({ message: 'net::ERR_CONNECTION_TIMED_OUT' }), false);
});

test('la détection de flux alimente le bouton Télécharger de la barre sans lancer MPV', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /media-detected-notice/);

    const handler = html.match(/function handleDetectedMedia\(stream\) \{[\s\S]*?\n        \}/);
    assert.ok(handler, 'Le gestionnaire de détection doit être présent.');
    assert.match(handler[0], /renderMediaDownloadAssistant\(stream\)/);
    assert.doesNotMatch(handler[0], /showToast|playDetectedStream|playWithMpv/);

    const normalizedHtml = html.replace(/\r\n/g, '\n');
    const scrollStart = normalizedHtml.indexOf('class="tv-nav-scroll');
    const menuIndex = normalizedHtml.indexOf('id="media-download-menu"');
    assert.ok(scrollStart >= 0 && menuIndex > scrollStart, 'Le bouton et le menu Télécharger doivent être dans la barre.');
    const scrollElementStart = normalizedHtml.lastIndexOf('<div', scrollStart);
    const scrollMarkup = normalizedHtml.slice(scrollElementStart, menuIndex);
    let scrollDepth = 0;
    for (const tag of scrollMarkup.matchAll(/<\\/?div\\b[^>]*>/gi)) {
        scrollDepth += tag[0].startsWith('</') ? -1 : 1;
    }
    assert.equal(scrollDepth, 0, 'Le menu Télécharger doit être un frère de la zone à défilement horizontal, et non un de ses descendants.');

    assert.match(html, /id="media-download-toolbar-button"/);
    assert.match(html, /id="media-download-menu"/);
    assert.match(html, /id="media-download-title"/);
    assert.match(html, /onclick="downloadDetectedStream\(\)"/);
    assert.doesNotMatch(html, /id="media-download-assistant"/);
    assert.match(html, /id="offline-screen"/);
    assert.match(html, /function openOfflinePage\(/);
    assert.doesNotMatch(html, /id="offline-library-modal"/);
    assert.match(html, /const onlineSessionIsValid/);
    const offlineOpen = html.match(/async function openOfflinePage\(returnTarget\) \{[\s\S]*?function returnFromOfflinePage\(/);
    assert.ok(offlineOpen, 'La navigation Hors ligne doit être définie.');
    assert.doesNotMatch(offlineOpen[0], /saveOfflineAccessSnapshot/, 'L’ouverture de la page ne doit pas renouveler la grâce hors ligne.');
    const downloadHandler = html.match(/async function downloadDetectedStream\(\) \{[\s\S]*?async function refreshOfflineAccessButton/);
    assert.ok(downloadHandler, 'Le démarrage du téléchargement doit être défini.');
    assert.match(downloadHandler[0], /await checkSubscriptionAccess\(\)/, 'Un téléchargement doit revérifier l’abonnement en ligne si l’autorisation locale manque.');
});

test('les commandes WebContentsView sont exposées par preload et enregistrées dans main', () => {
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(projectRoot, 'desktop/preload.cjs'), 'utf8');

    const methods = [
        ['openFilmView', 'film-view:open'],
        ['setFilmViewBounds', 'film-view:set-bounds'],
        ['setFilmViewVisible', 'film-view:set-visible'],
        ['navigateFilmView', 'film-view:navigate'],
        ['destroyFilmView', 'film-view:destroy']
    ];

    for (const [method, channel] of methods) {
        assert.ok(preload.includes(method + ':'), 'Preload doit exposer ' + method + '.');
        assert.ok(main.includes('ipcMain.handle(\'' + channel + '\''), 'Main doit gérer ' + channel + '.');
    }
});


test('l’assistant de téléchargement Films est une vue native isolée au-dessus du serveur', async () => {
    const { EventEmitter } = require('node:events');
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    const moduleStub = { exports: {} };
    const sentMessages = [];
    let createdOptions = null;
    let createdFile = '';
    let addedViews = [];

    class FakeWebContentsView {
        constructor(options) {
            createdOptions = options;
            this.visible = false;
            this.bounds = null;
            this.webContents = new EventEmitter();
            this.webContents.isDestroyed = () => false;
            this.webContents.setBackgroundColor = () => {};
            this.webContents.send = (...args) => sentMessages.push(args);
            this.webContents.loadFile = async filePath => {
                createdFile = filePath;
                queueMicrotask(() => this.webContents.emit('did-finish-load'));
            };
            this.webContents.destroy = () => this.webContents.emit('destroyed');
        }
        setBounds(bounds) { this.bounds = bounds; }
        setVisible(visible) { this.visible = visible; }
    }

    const fakeRequire = id => {
        if (id === 'electron') return { WebContentsView: FakeWebContentsView };
        if (id === 'node:path') return path;
        if (id === './film-download-assistant.cjs') return require(path.join(projectRoot, 'desktop/film-download-assistant.cjs'));
        if (id === './security/url-validator.cjs') return {
            normalizeHttpUrl: value => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
                } catch {
                    return null;
                }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };

    vm.runInNewContext(source, {
        module: moduleStub,
        exports: moduleStub.exports,
        require: fakeRequire,
        __dirname: path.join(projectRoot, 'desktop'),
        console,
        setImmediate,
        queueMicrotask,
        URL
    });

    const requested = [];
    const hostWindow = new EventEmitter();
    hostWindow.isDestroyed = () => false;
    hostWindow.getContentSize = () => [1280, 800];
    hostWindow.contentView = {
        addChildView: view => addedViews.push(view),
        removeChildView: view => { addedViews = addedViews.filter(item => item !== view); }
    };
    const { FilmViewManager } = moduleStub.exports;
    const manager = new FilmViewManager({
        getWindow: () => hostWindow,
        partition: 'persist:test',
        onDownloadRequested: async request => {
            requested.push(request);
            return { id: 'download-1', title: request.title };
        }
    });
    manager.visible = true;
    manager.downloadAssistantArmed = true;

    assert.equal(manager.showDownloadAssistant({
        id: 'stream-1',
        url: 'https://cdn.example/Movie.mp4?sig=private',
        title: 'Movie',
        type: 'mp4',
        pageOrigin: 'https://films.example'
    }), true);

    for (let attempt = 0; attempt < 10 && !manager.downloadOverlayReady; attempt += 1) {
        await new Promise(resolve => setImmediate(resolve));
    }

    const overlay = manager.downloadOverlayView;
    assert.ok(overlay);
    assert.equal(manager.downloadOverlayReady, true);
    assert.equal(addedViews.length, 1);
    assert.equal(createdOptions.webPreferences.contextIsolation, true);
    assert.equal(createdOptions.webPreferences.nodeIntegration, false);
    assert.equal(createdOptions.webPreferences.sandbox, true);
    assert.ok(createdOptions.webPreferences.preload.endsWith('film-download-overlay-preload.cjs'));
    assert.ok(createdFile.endsWith('film-download-overlay.html'));
    assert.equal(overlay.visible, true);
    assert.ok(overlay.bounds.x > 900);
    assert.equal(sentMessages[0][0], 'film-download-overlay:media');
    assert.equal(sentMessages[0][1].title, 'Movie');
    assert.equal(JSON.stringify(sentMessages[0]).includes('sig=private'), false);

    const token = manager.activeDownloadPrompt.token;
    const started = await manager.requestDownload(token, 'Film local');
    assert.equal(started.id, 'download-1');
    assert.equal(started.title, 'Film local');
    assert.equal(requested.length, 1);
    assert.equal(requested[0].streamId, 'stream-1');
    assert.equal(manager.updateDownloadProgress({
        id: 'download-1',
        state: 'downloading',
        downloadedBytes: 1024,
        totalBytes: 2048
    }), true);
    assert.equal(sentMessages.at(-1)[0], 'film-download-overlay:progress');
    assert.equal(sentMessages.at(-1)[1].token, token);
    await assert.rejects(manager.requestDownload(token, 'second attempt'), /n’est plus disponible/);

    manager.destroy();
    assert.equal(manager.downloadOverlayView, null);
    assert.equal(addedViews.length, 0);
});
