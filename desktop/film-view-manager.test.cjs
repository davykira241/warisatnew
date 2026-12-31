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

test('les URL VIDZY signées du chemin /dl/ sont routées avant le bloqueur de popup', () => {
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
                } catch { return null; }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };
    vm.runInNewContext(source, { module: moduleStub, exports: moduleStub.exports, require: fakeRequire, console, URL });
    const { FilmViewManager } = moduleStub.exports;
    const events = [];
    const manager = new FilmViewManager({
        getWindow: () => null,
        partition: 'persist:test',
        shouldBlockPopup: () => { events.push('adblock'); return true; },
        onSignedDownloadPopup: (url, contents, details) => {
            events.push(['signed-download', url, contents, details.referrer.url]);
            return url.startsWith('https://u14.vidzy.org/dl/');
        },
        onDirectMediaPopup: () => { events.push('generic-media'); return true; }
    });
    const contents = { getURL: () => 'https://films.example/watch/1' };
    const signedUrl = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&r=1048576&t=g&s=signature&fn=';
    const result = manager.handleWindowOpen(contents, {
        url: signedUrl, referrer: { url: 'https://player.example/embed/1' }
    });
    assert.equal(result.action, 'deny');
    assert.deepEqual(events.map(event => Array.isArray(event) ? [event[0], event[1], event[3]] : event),
        [['signed-download', signedUrl, 'https://player.example/embed/1']]);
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
    assert.match(handler[0], /stream\.source !== 'films'/);
    assert.match(handler[0], /activeServerKey !== 'FILMS'/);
    assert.match(handler[0], /renderMediaDownloadAssistant\(stream\)/);
    assert.doesNotMatch(handler[0], /showToast|playDetectedStream|playWithMpv/);

    const normalizedHtml = html.replace(/\r\n/g, '\n');
    const scrollStart = normalizedHtml.indexOf('class="tv-nav-scroll');
    const menuIndex = normalizedHtml.indexOf('id="media-download-menu"');
    assert.ok(scrollStart >= 0 && menuIndex > scrollStart, 'Le bouton et le menu Télécharger doivent être dans la barre.');
    const scrollElementStart = normalizedHtml.lastIndexOf('<div', scrollStart);
    const scrollMarkup = normalizedHtml.slice(scrollElementStart, menuIndex);
    let scrollDepth = 0;
    for (const tag of scrollMarkup.matchAll(/<\/?div\b[^>]*>/gi)) {
        scrollDepth += tag[0].startsWith('</') ? -1 : 1;
    }
    assert.equal(scrollDepth, 0, 'Le menu Télécharger doit être un frère de la zone à défilement horizontal, et non un de ses descendants.');

    assert.match(html, /id="media-download-toolbar-button"/);
    assert.match(html, /id="media-download-menu"/);
    assert.match(html, /id="media-download-stream-list"/);
    assert.match(html, /function downloadDetectedStream\(streamId/);
    assert.match(html, /startOfflineDownload\(streamId, title, 'films'\)/);
    assert.doesNotMatch(html, /film-download-overlay/);
    assert.doesNotMatch(html, /id="media-download-assistant"/);
    assert.match(html, /id="offline-screen"/);
    assert.match(html, /function openOfflinePage\(/);
    assert.doesNotMatch(html, /id="offline-library-modal"/);
    assert.match(html, /const onlineSubscriberSessionIsValid/);
    const offlineOpen = html.match(/async function openOfflinePage\(returnTarget\) \{[\s\S]*?function returnFromOfflinePage\(/);
    assert.ok(offlineOpen, 'La navigation Hors ligne doit être définie.');
    assert.doesNotMatch(offlineOpen[0], /saveOfflineAccessSnapshot/, 'L’ouverture de la page ne doit pas renouveler la grâce hors ligne.');
    const downloadHandler = html.match(/async function downloadDetectedStream\([^)]*\) \{[\s\S]*?async function refreshOfflineAccessButton/);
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

test('la WebContentsView native est réellement masquée et réaffichée par le gestionnaire', () => {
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
    const visibilityChanges = [];
    const contents = {
        isDestroyed: () => false,
        getURL: () => 'https://films.example/',
        isLoading: () => false,
        canGoBack: () => false,
        canGoForward: () => false
    };
    const manager = new FilmViewManager({
        getWindow: () => null,
        partition: 'persist:test'
    });
    manager.view = {
        webContents: contents,
        setVisible: visible => visibilityChanges.push(visible)
    };
    manager.lastBounds = { x: 0, y: 48, width: 1280, height: 752 };

    const hidden = manager.setVisible(false);
    assert.equal(hidden.success, true);
    assert.equal(hidden.visible, false);
    const shown = manager.setVisible(true);
    assert.equal(shown.success, true);
    assert.equal(shown.visible, true);
    assert.deepEqual(visibilityChanges, [false, true]);
});

test('le menu Télécharger passe devant la WebContentsView native et restaure Films à la fermeture', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const blockingOverlay = html.match(/function filmViewHasBlockingOverlay\(\) \{[\s\S]*?\n        \}/);
    const toggle = html.match(/function toggleMediaDownloadMenu\(\) \{[\s\S]*?\n        \}/);
    const hide = html.match(/function hideMediaDownloadAssistant\(\) \{[\s\S]*?\n        \}/);
    const visibility = html.match(/async function syncFilmViewVisibility\(\) \{[\s\S]*?\n        \}/);

    assert.ok(blockingOverlay, 'La liste des panneaux qui masquent Films doit exister.');
    assert.ok(toggle, 'Le bouton de barre doit gérer le menu Télécharger.');
    assert.ok(hide, 'La fermeture du menu doit être gérée.');
    assert.ok(visibility, 'La visibilité de la vue Films doit être centralisée.');
    const observer = html.match(/for \(const id of \[[\s\S]*?\]\) \{/);
    const queue = html.match(/function queueFilmViewVisibility\(visible\) \{[\s\S]*?\n        \}/);
    assert.ok(observer, 'Le menu doit être surveillé comme les autres panneaux.');
    assert.ok(queue, 'Les demandes de visibilité doivent être sérialisées.');
    assert.match(blockingOverlay[0], /'media-download-menu'/);
    assert.match(observer[0], /'media-download-menu'/);
    assert.match(toggle[0], /await queueFilmViewVisibility\(false\)/);
    assert.match(toggle[0], /await syncFilmViewVisibility\(\)/);
    assert.ok(toggle[0].indexOf('await queueFilmViewVisibility(false)') < toggle[0].indexOf("menu.classList.remove('hidden')"),
        'La vue native doit être masquée avant de révéler le menu.');
    assert.match(hide[0], /await syncFilmViewVisibility\(\)/);
    assert.match(queue[0], /filmViewVisibilityQueue/);
    assert.match(visibility[0], /!filmViewHasBlockingOverlay\(\)/);
});

test('FilmViewManager ne crée plus de vue de téléchargement flottante', () => {
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    assert.doesNotMatch(source, /film-download-overlay|downloadOverlay|downloadAssistantArmed/);
});


test('le bouton de récupération de métadonnées cible le titre sélectionné et affiche ses retours dans la fiche', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(projectRoot, 'desktop/preload.cjs'), 'utf8');
    assert.match(html, /id="offline-detail-enrich"[^>]*onclick="refreshOfflineDetailsMetadata\(\)"/);
    assert.match(html, /id="offline-detail-enrich-status"/);
    assert.match(html, /getCurrentFilmMetadata\(currentTitle\)/);
    assert.match(preload, /getCurrentFilmMetadata: expectedTitle => ipcRenderer\.invoke\('offline:get-film-page-metadata', expectedTitle\)/);
    assert.match(main, /buildFilmMetadataScript\(expectedTitle\)/);
    assert.match(main, /Aucune métadonnée détectable sur cette page/);
    assert.match(main, /ipcMain\.handle\('offline:update-metadata'/);
});


test('le lecteur Hors ligne bascule automatiquement vers MPV si Chromium ne décode pas le codec', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(projectRoot, 'desktop/preload.cjs'), 'utf8');

    const fallback = html.match(/async function fallbackOfflinePlaybackToMpv\(\) \{[\s\S]*?\n        \}/);
    const videoError = html.match(/video\.addEventListener\('error', \(\) => \{[\s\S]*?\n            \}\);/);
    const playbackToggle = html.match(/async function toggleOfflinePlayerPlayback\(\) \{[\s\S]*?\n        \}/);
    const playOffline = html.match(/async function playOfflineDownload\(id\) \{[\s\S]*?\n        \}/);

    assert.ok(fallback, 'Le repli automatique vers MPV doit exister.');
    assert.match(fallback[0], /window\.warisatDesktop\?\.playOfflineDownload/);
    assert.match(fallback[0], /playWithMpv\(id\)/);
    assert.match(fallback[0], /closeOfflineInlinePlayer\(\)/);
    assert.match(videoError?.[0] || '', /fallbackOfflinePlaybackToMpv\(\)/);
    assert.match(playbackToggle?.[0] || '', /NotSupportedError/);
    assert.match(playbackToggle?.[0] || '', /fallbackOfflinePlaybackToMpv\(\)/);
    assert.match(playOffline?.[0] || '', /NotSupportedError/);
    assert.match(playOffline?.[0] || '', /fallbackOfflinePlaybackToMpv\(\)/);
    assert.match(preload, /playOfflineDownload: id => ipcRenderer\.invoke\('offline:play', id\)/);
    assert.match(main, /ipcMain\.handle\('offline:play'[\s\S]*?mpvManager\.play\(\{ url \}\)/);
});
