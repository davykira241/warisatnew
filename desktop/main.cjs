const { app, BrowserWindow, ipcMain, session, shell, clipboard, Menu, dialog, safeStorage } = require('electron');
const path = require('node:path');
const fsPromises = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { parseWarisatAuthDeepLink, findWarisatAuthDeepLink } = require('./auth-deep-link.cjs');
const { normalizeHttpUrl } = require('./security/url-validator.cjs');
const { isTrustedMainFrame } = require('./security/ipc-security.cjs');
const { isDirectMediaUrl } = require('./media-url.cjs');
const { DevtoolsMonitor } = require('./network/devtools-monitor.cjs');
const { StreamManager } = require('./streaming/stream-manager.cjs');
const { MpvManager, findMpvExecutable } = require('./mpv/mpv-manager.cjs');
const { HeaderModifier } = require('./network/header-modifier.cjs');
const { WebRequestCoordinator } = require('./network/web-request-coordinator.cjs');
const { AdblockManager } = require('./adblock/adblock-manager.cjs');
const { StreamProxy } = require('./streaming/stream-proxy.cjs');
const { VpnManager } = require('./vpn/vpn-manager.cjs');
const { FilmViewManager } = require('./film-view-manager.cjs');
const { MediaAiEngine, classifyFailure } = require('./media-ai/media-ai-engine.cjs');
const { getCookiesForStream } = require('./streaming/cookie-manager.cjs');
const { OfflineDownloadManager } = require('./offline/offline-download-manager.cjs');
const { N_m3u8DlRunner } = require('./offline/n-m3u8dl-runner.cjs');
const { FilmDownloadSourceCache } = require('./offline/film-download-source-cache.cjs');
const { FilmSiteDownloadCapture } = require('./offline/film-site-download-capture.cjs');
const { isSignedFilmDownloadUrl, buildSignedFilmDownloadHeaders } = require('./offline/signed-film-download-url.cjs');
const { buildFilmMetadataScript, normalizeFilmMetadata } = require('./offline/film-page-metadata.cjs');
const { buildOfflineAccessRecord, validateOfflineAccessRecord } = require('./offline/offline-access.cjs');

const browserPartition = 'persist:warisat-beta3-vypn-lab';

app.setAppUserModelId('com.warisat.tv.beta3lab');
app.setPath('userData', path.join(app.getPath('appData'), 'Warisat-Beta-3.0-VYPN-Lab'));
app.commandLine.appendSwitch('use-gpu-in-tests');
app.commandLine.appendSwitch('ignore-gpu-blacklist');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Autorise le chargement de flux/ressources HTTP dans un contexte sécurisé pendant les tests
app.commandLine.appendSwitch('allow-running-insecure-content');

if (process.platform === 'win32') {
    const mpvReleaseDirectory = app.isPackaged
        ? path.join(process.resourcesPath, 'mpv')
        : path.join(app.getAppPath(), 'build', 'mpv', 'win-x64');
    if (existsSync(path.join(mpvReleaseDirectory, 'mpv.exe'))) {
        process.chdir(mpvReleaseDirectory);
    }
}

let mainWindow;
let mainWindowRendererReady = false;
let pendingWarisatAuthDeepLink = findWarisatAuthDeepLink(process.argv);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
let mpvWindow;
let monitor;
let filmMonitor;
let streamManager;
let isQuitting = false;
let headerModifier;
let streamProxy;
let webRequestCoordinator;
let adBlockManager;
let vpnManager;
let tabManager;
let navigationManager;
let filmViewManager;
let mediaAiEngine;
let offlineDownloadManager;
let filmSiteDownloadCapture;
let offlineEntitlementPath;
const filmDownloadSourceCache = new FilmDownloadSourceCache({
    maxEntries: 120,
    ttlMs: 15 * 60 * 1000
});


function dispatchWarisatAuthDeepLink() {
    if (!pendingWarisatAuthDeepLink || !mainWindow || mainWindow.isDestroyed() || !mainWindowRendererReady) return false;
    const url = pendingWarisatAuthDeepLink;
    pendingWarisatAuthDeepLink = null;
    mainWindow.webContents.send('warisat-auth-deep-link', { url });
    return true;
}

function queueWarisatAuthDeepLink(rawUrl) {
    const validUrl = parseWarisatAuthDeepLink(rawUrl);
    if (!validUrl) return false;
    pendingWarisatAuthDeepLink = validUrl;
    dispatchWarisatAuthDeepLink();
    return true;
}

if (hasSingleInstanceLock) {
    app.on('second-instance', (_event, commandLine) => {
        const authUrl = findWarisatAuthDeepLink(commandLine);
        if (authUrl) queueWarisatAuthDeepLink(authUrl);
        if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
        } else if (app.isReady()) {
            createWindow();
        }
    });
    app.on('open-url', (event, url) => {
        event.preventDefault();
        queueWarisatAuthDeepLink(url);
    });
}

function closeMpvWindow() {
    const window = mpvWindow;
    mpvWindow = null;
    if (window && !window.isDestroyed()) window.destroy();
}

function getMpvWindowHandle() {
    closeMpvWindow();
    return null;
}

const mpvManager = new MpvManager({
    executable: findMpvExecutable({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath
    }),
    getWindowHandle: getMpvWindowHandle,
    onStateChange: state => {
        sendToMain('mpv-state-changed', state);
        if (state.state === 'stopped' || state.state === 'error') closeMpvWindow();
    }
});

function assertTrustedFrame(event) {
    if (!isTrustedMainFrame(event, mainWindow?.webContents)) {
        throw new Error('Requête de l’application non autorisée.');
    }
}

function sendToMain(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

async function isOfflineEncryptionAvailable() {
    if (!offlineEntitlementPath || typeof safeStorage.isAsyncEncryptionAvailable !== 'function') return false;
    try {
        return await safeStorage.isAsyncEncryptionAvailable();
    } catch {
        return false;
    }
}

async function writeEncryptedOfflineRecord(plainText) {
    const encrypted = await safeStorage.encryptStringAsync(plainText);
    const temporaryPath = offlineEntitlementPath + '.tmp';
    await fsPromises.writeFile(temporaryPath, encrypted, { mode: 0o600 });
    await fsPromises.rename(temporaryPath, offlineEntitlementPath);
}

async function readOfflineEntitlement() {
    if (!await isOfflineEncryptionAvailable()) {
        return { allowed: false, reason: 'secure-storage-unavailable' };
    }
    try {
        const encrypted = await fsPromises.readFile(offlineEntitlementPath);
        const decrypted = await safeStorage.decryptStringAsync(encrypted);
        const plainText = typeof decrypted === 'string' ? decrypted : decrypted.result;
        const record = JSON.parse(plainText);
        if (decrypted?.shouldReEncrypt) {
            await writeEncryptedOfflineRecord(plainText);
        }
        return validateOfflineAccessRecord(record);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.warn('Lecture de l’autorisation hors ligne impossible :', error.message);
        }
        return { allowed: false, reason: 'missing-or-invalid' };
    }
}

async function saveOfflineEntitlement(profile) {
    if (!await isOfflineEncryptionAvailable()) {
        throw new Error('Le stockage sécurisé Windows est indisponible ; le mode hors ligne ne peut pas être activé.');
    }
    const record = buildOfflineAccessRecord(profile);
    if (!record) {
        await clearOfflineEntitlement();
        return { allowed: false, reason: 'subscription-inactive' };
    }
    await fsPromises.mkdir(path.dirname(offlineEntitlementPath), { recursive: true });
    await writeEncryptedOfflineRecord(JSON.stringify(record));
    return validateOfflineAccessRecord(record);
}

async function clearOfflineEntitlement() {
    if (!offlineEntitlementPath) return { success: true };
    await fsPromises.rm(offlineEntitlementPath, { force: true });
    await fsPromises.rm(offlineEntitlementPath + '.tmp', { force: true }).catch(() => {});
    return { success: true };
}

function getTrustedWindowState() {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    return {
        minimized: mainWindow.isMinimized(),
        maximized: mainWindow.isMaximized(),
        fullscreen: mainWindow.isFullScreen()
    };
}

function playStream(url) {
    return withMpvWindow(() => streamManager.playManual(url));
}

async function withMpvWindow(play) {
    closeMpvWindow();
    return await play();
}

async function startOfflineDownloadForStream(streamId, title, source = 'films') {
    if (source !== 'films') {
        throw new Error('Les téléchargements sont réservés aux flux détectés sur le serveur Films.');
    }
    if (typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence de la source Films est invalide. Relancez la détection.');
    }
    if (!offlineDownloadManager) {
        throw new Error('Le moteur de téléchargement hors ligne n’a pas démarré. Fermez puis relancez WariSat.');
    }
    if (!streamProxy?.port || !streamManager) {
        throw new Error('La passerelle média locale n’est pas prête. Relancez WariSat puis réessayez.');
    }

    const access = await readOfflineEntitlement();
    if (!access.allowed) {
        throw new Error('Téléchargement non autorisé : reconnectez-vous à Internet pour vérifier votre abonnement' +
            (access.reason ? ' (' + access.reason + ').' : '.'));
    }

    // Les URL signées restent dans le processus principal. L'IA compare les sources
    // observées dans ce lecteur Films, puis le proxy vérifie chaque playlist candidate.
    const stream = filmDownloadSourceCache.get(streamId) || filmMonitor?.detector?.get(streamId);
    if (!stream) {
        throw new Error('La source Films a expiré ou a été actualisée. Relancez la vidéo pour la détecter à nouveau.');
    }
    if (!mediaAiEngine || typeof mediaAiEngine.planDownloadSources !== 'function') {
        throw new Error('Le moteur IA local de sélection des sources est indisponible.');
    }
    const related = filmDownloadSourceCache.getRelatedCandidates(streamId);
    const candidates = related.length ? related : [stream];
    if (!candidates.some(candidate => candidate.id === streamId)) candidates.push(stream);
    const inspected = await offlineDownloadManager.inspectDownloadSources(candidates);
    const plan = mediaAiEngine.planDownloadSources(inspected);
    const selected = candidates.find(candidate => candidate.id === plan.recommendedCandidateId);
    if (!selected || !plan.recommendation) {
        const protectedOnly = inspected.length > 0 && inspected.every(candidate =>
            candidate.reasonCode === 'encrypted-or-protected'
        );
        throw new Error(protectedOnly
            ? 'Les sources détectées sont chiffrées ou protégées. WariSat ne contourne pas ces protections.'
            : 'Aucun fichier vidéo direct valide ni playlist VOD complète n’a été vérifié. Relancez le film puis réessayez.');
    }
    const started = await offlineDownloadManager.startDownload({
        stream: selected,
        title: typeof title === 'string' ? title.slice(0, 120) : ''
    });
    // La fiche est lue depuis le même WebContents Films, sans exposer le flux signé
    // au renderer et sans retarder le pipeline vidéo. Les images sont ensuite mises en cache.
    const filmContents = filmViewManager?.webContents;
    if (filmContents && !filmContents.isDestroyed?.()) {
        void filmContents.executeJavaScript(buildFilmMetadataScript(), false)
            .then(metadata => offlineDownloadManager?.setDownloadMetadata(started.id, metadata))
            .catch(() => {});
    }
    return {
        ...started,
        sourceSelection: {
            strategy: plan.strategy,
            message: plan.recommendation.message,
            candidatesAnalyzed: inspected.length,
            eligibleCandidates: plan.eligibleCount
        }
    };
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 800,
        minHeight: 500,
        backgroundColor: '#050507',
        frame: false,
        titleBarStyle: 'hidden',
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: true,
            partition: browserPartition
        }
    });
    Menu.setApplicationMenu(null);

    filmViewManager = new FilmViewManager({
        getWindow: () => mainWindow,
        partition: browserPartition,
        onStateChange: state => sendToMain('film-view:state-changed', state),
        onWebContentsCreated: webContents => {
            filmSiteDownloadCapture?.attach(webContents.session);
            filmMonitor?.detach();
            filmMonitor = new DevtoolsMonitor(webContents, {
                onMediaDetected: stream => {
                    // L'évènement UI masque les URL signées. Le processus principal garde
                    // une copie éphémère de la source d'origine, indexée par le même ID.
                    const fullStream = typeof stream?.id === 'string'
                        ? filmMonitor?.detector?.get(stream.id)
                        : null;
                    if (fullStream) filmDownloadSourceCache.remember(fullStream);
                    sendToMain('media-stream-detected', { ...stream, source: 'films' });
                },
                onError: () => sendToMain('network-monitor-status', {
                    status: 'limited',
                    source: 'films'
                })
            });
            void filmMonitor.attach();
        },
        onWebContentsDestroyed: webContents => {
            if (filmMonitor?.webContents === webContents) {
                filmMonitor.detach();
                filmMonitor = null;
            }
        },
        shouldBlockPopup: (url, referrer) => Boolean(
            adBlockManager?.shouldBlockPopup(url, referrer)
        ),
        onSignedDownloadPopup: (rawUrl, webContents, details) => {
            if (!isSignedFilmDownloadUrl(rawUrl)) return false;
            if (!webContents || webContents.isDestroyed?.() || webContents !== filmViewManager?.webContents) return false;
            const capture = filmSiteDownloadCapture;
            if (!capture || typeof capture.trackSignedDownload !== 'function') {
                sendToMain('offline:download-error', {
                    code: 'download-unavailable',
                    message: 'Le gestionnaire de téléchargements Films n’est pas prêt. Rechargez le lecteur puis réessayez.'
                });
                return true;
            }
            // Garder l’URL signée exacte : la même vue et sa session réutilisent les cookies.
            // Seuls le Referer du clic et le User-Agent de cette vue sont repris.
            if (!capture.trackSignedDownload(rawUrl)) return true;
            try {
                webContents.downloadURL(rawUrl, {
                    headers: buildSignedFilmDownloadHeaders(webContents, details, rawUrl)
                });
            } catch (error) {
                capture.forgetSignedDownload(rawUrl);
                capture.reportError(error);
            }
            return true;
        },
        onDirectMediaPopup: url => {
            if (!isDirectMediaUrl(url)) return false;
            return Boolean(filmMonitor?.offerPopup(url));
        },
    });

    const appDocumentUrl = pathToFileURL(path.join(app.getAppPath(), 'index.html')).href;
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (url !== appDocumentUrl) event.preventDefault();
    });
    mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame && url !== appDocumentUrl) event.preventDefault();
    });

    mainWindow.webContents.setWindowOpenHandler(details => {
        const url = normalizeHttpUrl(details.url);
        if (!url) return { action: 'deny' };
        if (isDirectMediaUrl(url)) {
            monitor?.offerPopup(url);
            return { action: 'deny' };
        }
        if (adBlockManager?.shouldBlockPopup(url, details.referrer)) return { action: 'deny' };
        sendToMain('popup-requested', { url, tabId: 'vypn-iframe' });
        return { action: 'deny' };
    });

    mainWindow.webContents.on('will-frame-navigate', (event, url) => {
        try {
            if (url !== 'about:blank' && !['http:', 'https:'].includes(new URL(url).protocol)) {
                event.preventDefault();
            }
        } catch {
            event.preventDefault();
        }
    });

    mainWindow.webContents.once('did-finish-load', () => {
        mainWindowRendererReady = true;
        dispatchWarisatAuthDeepLink();
        monitor = new DevtoolsMonitor(mainWindow.webContents, {
            onMediaDetected: stream => sendToMain('media-stream-detected', { ...stream, source: 'main' }),
            onError: () => sendToMain('network-monitor-status', { status: 'limited' })
        });
        void monitor.attach();
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
        if (errorCode !== -3) {
            sendToMain('network-load-error', {
                code: errorCode,
                description: String(errorDescription || 'Erreur réseau').slice(0, 160),
                isMainFrame: Boolean(isMainFrame)
            });
        }
    });

    mainWindow.loadFile(path.join(app.getAppPath(), 'index.html'));
    for (const channel of ['maximize', 'unmaximize', 'restore', 'minimize', 'closed']) {
        if (channel === 'closed') {
            mainWindow.on(channel, () => sendToMain('window-state-changed', { closed: true }));
        } else {
            mainWindow.on(channel, () => sendToMain('window-state-changed', getTrustedWindowState()));
        }
    }
    mainWindow.on('close', () => {
        // Arrêter la vue native avant la destruction de sa fenêtre hôte.
        filmViewManager?.destroy();
        filmViewManager = null;
        filmMonitor?.detach();
        filmMonitor = null;
    });

    mainWindow.on('closed', () => {
        monitor?.detach();
        monitor = null;
        tabManager?.destroy?.();
        tabManager = null;
        navigationManager = null;
        filmViewManager?.destroy();
        filmViewManager = null;
        filmMonitor?.detach();
        filmMonitor = null;
        filmDownloadSourceCache.clear();
        mainWindow = null;
        mainWindowRendererReady = false;
    });
}

ipcMain.handle('play-with-mpv', async (event, url) => {
    assertTrustedFrame(event);
    return playStream(url);
});

ipcMain.handle('play-detected-stream', async (event, streamId) => {
    assertTrustedFrame(event);
    if (typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence du flux vidéo est invalide.');
    }
    const stream = monitor?.detector.get(streamId) || filmMonitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible. Rechargez la page et réessayez.');

    return withMpvWindow(() => streamManager.playDetected(stream));
});

ipcMain.handle('media-ai:open-detected', async (event, streamId) => {
    assertTrustedFrame(event);
    if (!mediaAiEngine || typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence du flux ou le moteur média IA est indisponible.');
    }
    const stream = monitor?.detector.get(streamId) || filmMonitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible. Rechargez la page et réessayez.');

    const plan = mediaAiEngine.planPlayback({
        url: stream.url,
        mimeType: stream.mimeType || '',
        resourceType: stream.resourceType || '',
        headers: stream.headers || {}
    });

    if (plan.primaryEngine === 'browser') {
        try {
            const prepared = await streamManager.prepareBrowserPlayback(stream.url, {
                mimeType: stream.mimeType || '',
                headers: stream.headers || {},
                forceProxy: true
            });
            return { plan, engine: 'browser', browserUrl: prepared.url, proxied: prepared.proxied };
        } catch (error) {
            if (!plan.canFallback || plan.fallbackEngine !== 'mpv') throw error;
            return {
                plan,
                engine: 'mpv',
                fallbackAttempted: true,
                fallbackReason: 'browser-proxy-unavailable'
            };
        }
    }

    return { plan, engine: 'mpv' };
});

ipcMain.handle('media-ai:prepare-detected-browser-url', async (event, streamId) => {
    assertTrustedFrame(event);
    if (typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence du flux vidéo est invalide.');
    }
    const stream = monitor?.detector.get(streamId) || filmMonitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible. Rechargez la page et réessayez.');
    return streamManager.prepareBrowserPlayback(stream.url, {
        mimeType: stream.mimeType || '',
        headers: stream.headers || {},
        forceProxy: true
    });
});

ipcMain.handle('copy-detected-stream', (event, streamId) => {
    assertTrustedFrame(event);
    if (typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence du flux vidéo est invalide.');
    }
    const stream = monitor?.detector.get(streamId) || filmMonitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible.');
    clipboard.writeText(stream.url);
    return { success: true };
});

ipcMain.handle('offline:save-access', async (event, profile) => {
    assertTrustedFrame(event);
    if (!profile || typeof profile !== 'object') throw new Error('Profil hors ligne invalide.');
    return saveOfflineEntitlement({
        userId: profile.userId,
        email: profile.email,
        expiresAt: profile.expiresAt,
        blocked: profile.blocked === true,
        isAdmin: profile.isAdmin === true
    });
});

ipcMain.handle('offline:get-access', event => {
    assertTrustedFrame(event);
    return readOfflineEntitlement();
});

ipcMain.handle('offline:clear-access', async event => {
    assertTrustedFrame(event);
    return clearOfflineEntitlement();
});

ipcMain.handle('offline:start-download', async (event, streamId, title, source = 'films') => {
    assertTrustedFrame(event);
    if (source !== 'films') throw new Error('Les téléchargements sont réservés au serveur Films.');
    return startOfflineDownloadForStream(streamId, title, 'films');
});

ipcMain.handle('offline:list', event => {
    assertTrustedFrame(event);
    if (!offlineDownloadManager) return { items: [], active: [] };
    return offlineDownloadManager.listDownloads();
});

ipcMain.handle('offline:get-film-page-metadata', async (event, expectedTitle = '') => {
    assertTrustedFrame(event);
    if (typeof expectedTitle !== 'string' || expectedTitle.length > 140) {
        throw new Error('Le titre du film à rechercher est invalide.');
    }
    const contents = filmViewManager?.webContents;
    if (!contents || contents.isDestroyed?.()) {
        throw new Error('La vue Films n’est pas ouverte. Ouvrez le serveur Films, puis affichez la page du film à enrichir.');
    }
    const pageUrl = contents.getURL?.() || '';
    if (!/^https?:\\/\\//i.test(pageUrl)) {
        throw new Error('Aucune page Films n’est chargée. Ouvrez le serveur Films et attendez que le contenu soit affiché.');
    }
    if (contents.isLoading?.()) {
        throw new Error('La page Films est encore en chargement. Réessayez dès que le contenu est visible.');
    }
    let extracted;
    try {
        extracted = await contents.executeJavaScript(buildFilmMetadataScript(expectedTitle), false);
    } catch (error) {
        throw new Error('Impossible de lire les informations de la page Films : ' + String(error?.message || error).slice(0, 180));
    }
    const metadata = normalizeFilmMetadata(extracted);
    if (!metadata) {
        throw new Error('Aucune métadonnée détectable sur cette page. Ouvrez la fiche du film, et non la page d’accueil du serveur Films.');
    }
    return metadata;
});

ipcMain.handle('offline:update-metadata', async (event, id, value) => {
    assertTrustedFrame(event);
    if (typeof id !== 'string' || id.length > 64 || !offlineDownloadManager) {
        throw new Error('Film hors ligne introuvable.');
    }
    // L’enrichissement ne télécharge ni ne lit le média : il modifie seulement la fiche
    // locale d’un fichier déjà présent dans la bibliothèque. L’accès au contenu reste
    // protégé par les contrôles dédiés de lecture et de téléchargement.
    const metadata = normalizeFilmMetadata(value);
    if (!metadata) throw new Error('Aucune information de film exploitable n’a été trouvée sur la page Films.');
    const result = await offlineDownloadManager.updateDownloadMetadata(id, metadata);
    if (!result?.success) throw new Error('Impossible de mettre à jour cette fiche de film.');
    return result;
});

ipcMain.handle('offline:cancel', (event, id) => {
    assertTrustedFrame(event);
    if (typeof id !== 'string' || id.length > 64) throw new Error('Identifiant de téléchargement invalide.');
    return offlineDownloadManager?.cancelDownload(id) || { success: false };
});

ipcMain.handle('offline:delete', async (event, id) => {
    assertTrustedFrame(event);
    if (typeof id !== 'string' || id.length > 64) throw new Error('Identifiant de téléchargement invalide.');
    return offlineDownloadManager?.deleteDownload(id) || { success: false };
});

ipcMain.handle('offline:get-playback-url', async (event, id) => {
    assertTrustedFrame(event);
    if (typeof id !== 'string' || id.length > 64 || !offlineDownloadManager) {
        throw new Error('Téléchargement hors ligne indisponible.');
    }
    const access = await readOfflineEntitlement();
    if (!access.allowed) throw new Error('L’accès hors ligne est expiré. Reconnectez WariSat pour vérifier votre abonnement.');
    return offlineDownloadManager.getPlaybackUrl(id);
});

ipcMain.handle('offline:play', async (event, id) => {
    assertTrustedFrame(event);
    if (typeof id !== 'string' || id.length > 64 || !offlineDownloadManager) {
        throw new Error('Téléchargement hors ligne indisponible.');
    }
    const access = await readOfflineEntitlement();
    if (!access.allowed) throw new Error('L’accès hors ligne est expiré. Reconnectez WariSat pour vérifier votre abonnement.');
    const url = offlineDownloadManager.getPlaybackUrl(id);
    return withMpvWindow(() => mpvManager.play({ url }));
});

ipcMain.handle('mpv-command', async (event, command) => {
    assertTrustedFrame(event);
    return mpvManager.command(command);
});

ipcMain.handle('mpv-status', event => {
    assertTrustedFrame(event);
    return { playing: Boolean(mpvManager.current) };
});

ipcMain.handle('media-ai:plan', (event, input) => {
    assertTrustedFrame(event);
    if (!mediaAiEngine || !input || typeof input !== 'object') {
        throw new Error('Le moteur média IA est indisponible.');
    }
    return mediaAiEngine.planPlayback({
        url: input.url,
        mimeType: typeof input.mimeType === 'string' ? input.mimeType.slice(0, 160) : '',
        resourceType: typeof input.resourceType === 'string' ? input.resourceType.slice(0, 80) : '',
        headers: input.headers && typeof input.headers === 'object' ? input.headers : {}
    });
});

ipcMain.handle('media-ai:prepare-browser-url', async (event, input) => {
    assertTrustedFrame(event);
    if (!streamManager || !input || typeof input !== 'object' || typeof input.url !== 'string') {
        throw new Error('La préparation du flux navigateur est indisponible.');
    }
    return streamManager.prepareBrowserPlayback(input.url, {
        mimeType: typeof input.mimeType === 'string' ? input.mimeType.slice(0, 160) : '',
        headers: input.headers && typeof input.headers === 'object' ? input.headers : {},
        forceProxy: input.forceProxy === true
    });
});

ipcMain.handle('media-ai:record-outcome', async (event, input) => {
    assertTrustedFrame(event);
    if (!mediaAiEngine || !input || typeof input !== 'object') {
        throw new Error('Le moteur média IA est indisponible.');
    }
    return mediaAiEngine.recordOutcome({
        plan: input.plan,
        engine: input.engine,
        success: input.success,
        failureCategory: input.failureCategory,
        startupMs: input.startupMs
    });
});

ipcMain.handle('media-ai:should-fallback', (event, input) => {
    assertTrustedFrame(event);
    if (!mediaAiEngine || !input || typeof input !== 'object') return false;
    return mediaAiEngine.shouldFallback(input);
});

ipcMain.handle('media-ai:classify-failure', (event, input) => {
    assertTrustedFrame(event);
    if (!input || typeof input !== 'object') return 'unknown';
    return classifyFailure({ code: input.code, message: input.message });
});

ipcMain.handle('media-ai:get-status', event => {
    assertTrustedFrame(event);
    return mediaAiEngine?.getStatus() || { enabled: false, mode: 'unavailable' };
});

ipcMain.handle('adblock:get-status', event => {
    assertTrustedFrame(event);
    return adBlockManager.getStatus();
});

ipcMain.handle('adblock:set-option', (event, key, enabled) => {
    assertTrustedFrame(event);
    return adBlockManager.setOption(key, enabled);
});

ipcMain.handle('adblock:set-whitelist', (event, domain, enabled) => {
    assertTrustedFrame(event);
    return adBlockManager.setWhitelisted(domain, enabled);
});

ipcMain.handle('adblock:refresh-filters', event => {
    assertTrustedFrame(event);
    return adBlockManager.refreshFilters();
});

ipcMain.handle('vpn:get-status', event => {
    assertTrustedFrame(event);
    return vpnManager.getStatus();
});

ipcMain.handle('vpn:get-servers', event => {
    assertTrustedFrame(event);
    return vpnManager.getServers();
});

ipcMain.handle('vpn:connect', async (event, serverId) => {
    assertTrustedFrame(event);
    return vpnManager.connect(serverId);
});

ipcMain.handle('vpn:disconnect', async event => {
    assertTrustedFrame(event);
    return vpnManager.disconnect();
});

ipcMain.handle('vpn:import-dialog', async event => {
    assertTrustedFrame(event);
    const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Importer une configuration WireGuard',
        filters: [{ name: 'Configuration WireGuard', extensions: ['conf'] }],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    const server = await vpnManager.importConfiguration(result.filePaths[0]);
    return { canceled: false, server };
});

ipcMain.handle('vpn:remove', async (event, serverId) => {
    assertTrustedFrame(event);
    return vpnManager.removeConfiguration(serverId);
});

ipcMain.handle('window:minimize', event => {
    assertTrustedFrame(event);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
    return getTrustedWindowState();
});

ipcMain.handle('window:toggle-maximize', event => {
    assertTrustedFrame(event);
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return getTrustedWindowState();
});

ipcMain.handle('window:close', event => {
    assertTrustedFrame(event);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return { success: true };
});

ipcMain.handle('window:get-state', event => {
    assertTrustedFrame(event);
    return getTrustedWindowState();
});

// ==================== VUE NATIVE DU SERVEUR FILMS ====================

ipcMain.handle('film-view:open', async event => {
    assertTrustedFrame(event);
    if (!filmViewManager) throw new Error('Le gestionnaire Films est indisponible.');
    return filmViewManager.open();
});

ipcMain.handle('film-view:set-bounds', (event, bounds) => {
    assertTrustedFrame(event);
    if (!filmViewManager) return { success: false, reason: 'manager-unavailable' };
    return filmViewManager.setBounds(bounds);
});

ipcMain.handle('film-view:set-visible', (event, visible) => {
    assertTrustedFrame(event);
    if (!filmViewManager) return { success: false, visible: false };
    return filmViewManager.setVisible(visible);
});

ipcMain.handle('film-view:navigate', async (event, action) => {
    assertTrustedFrame(event);
    if (!filmViewManager) throw new Error('Le gestionnaire Films est indisponible.');
    return filmViewManager.navigate(action);
});

ipcMain.handle('film-view:destroy', event => {
    assertTrustedFrame(event);
    filmViewManager?.destroy();
    return { success: true };
});

ipcMain.handle('open-external-url', async (event, value) => {
    assertTrustedFrame(event);
    const url = normalizeHttpUrl(value);
    if (!url) throw new Error('Seules les URL HTTP ou HTTPS peuvent être ouvertes.');
    await shell.openExternal(url);
    return { success: true };
});

if (hasSingleInstanceLock) app.whenReady().then(async () => {
    offlineEntitlementPath = path.join(app.getPath('userData'), 'offline-entitlement.enc');
    if (process.defaultApp && process.argv.length >= 2) {
        app.setAsDefaultProtocolClient('warisat', process.execPath, [path.resolve(process.argv[1])]);
    } else {
        app.setAsDefaultProtocolClient('warisat');
    }
    const browserSession = session.fromPartition(browserPartition, { cache: true });
    mediaAiEngine = new MediaAiEngine({
        storagePath: path.join(app.getPath('userData'), 'media-ai-profile.json')
    });
    try {
        await mediaAiEngine.initialize();
    } catch (error) {
        console.error('Initialisation du moteur média IA impossible :', error.message);
        mediaAiEngine = null;
    }
    browserSession.setPermissionRequestHandler((_webContents, permission, callback) => {
        const allowed = ['fullscreen', 'videoCapture', 'audioCapture'].includes(permission);
        callback(Boolean(allowed));
    });
    browserSession.setPermissionCheckHandler((_webContents, permission) => {
        return ['fullscreen', 'videoCapture', 'audioCapture'].includes(permission);
    });
    webRequestCoordinator = new WebRequestCoordinator(browserSession, {
        onError: (error, event) => {
            console.error(`Erreur du gestionnaire webRequest (${event}):`, error.message);
            sendToMain('adblock-error', { message: 'Une erreur réseau a limité la protection.' });
        }
    });
    headerModifier = new HeaderModifier();
    webRequestCoordinator.addHandler('beforeSendHeaders', 'header-modifier', details => {
        const contents = filmViewManager?.webContents;
        const signedFilmDownload = isSignedFilmDownloadUrl(details.url) && contents &&
            (details.webContents === contents || details.webContentsId === contents.id);
        // Ne pas remplacer les en-têtes explicites de downloadURL pour ce seul lien signé.
        return signedFilmDownload
            ? { requestHeaders: details.requestHeaders }
            : headerModifier.apply(details);
    });
    adBlockManager = new AdblockManager({
        electronSession: browserSession,
        ipcMain,
        webRequestCoordinator,
        userDataPath: app.getPath('userData'),
        allowSignedDownloadRequest: details => {
            const contents = filmViewManager?.webContents;
            return Boolean(contents && !contents.isDestroyed?.() &&
                (details.webContents === contents || details.webContentsId === contents.id) &&
                isSignedFilmDownloadUrl(details.url));
        },
        onStatusChange: status => sendToMain('adblock-status-changed', status),
        onError: (error, source) => {
            console.error(`Erreur Adblock (${source}):`, error.message);
            sendToMain('adblock-error', { message: 'La protection publicitaire a rencontré une erreur.' });
        }
    });
    try {
        await adBlockManager.initialize();
    } catch (error) {
        adBlockManager.error = 'Les listes de protection sont indisponibles.';
        console.error('Initialisation du moteur Adblock impossible :', error.message);
    }

    vpnManager = new VpnManager({
        app,
        onStatusChange: status => sendToMain('vpn-status-changed', status)
    });
    await vpnManager.initialize();

    streamProxy = new StreamProxy({
        cookieResolver: targetUrl => getCookiesForStream(browserSession, targetUrl),
        onTransfer: ({ transferId, bytes }) => offlineDownloadManager?.reportProxyTransfer?.(transferId, bytes)
    });
    try {
        await streamProxy.start();
    } catch (error) {
        console.error('Démarrage de StreamProxy impossible :', error.message);
    }
    streamManager = new StreamManager({
        mpvManager,
        electronSession: browserSession,
        streamProxy
    });
    const hlsDownloaderDirectory = app.isPackaged
        ? path.join(process.resourcesPath, 'hls-downloader')
        : path.join(app.getAppPath(), 'build', 'hls-downloader', 'win-x64');
    const hlsRunner = process.platform === 'win32'
        ? new N_m3u8DlRunner({
            executablePath: path.join(hlsDownloaderDirectory, 'N_m3u8DL-RE.exe'),
            ffmpegPath: path.join(hlsDownloaderDirectory, 'ffmpeg.exe'),
            ffprobePath: path.join(hlsDownloaderDirectory, 'ffprobe.exe')
        })
        : null;
    offlineDownloadManager = new OfflineDownloadManager({
        rootPath: path.join(app.getPath('userData'), 'offline-media'),
        electronSession: browserSession,
        streamManager,
        hlsRunner,
        onProgress: progress => {
            sendToMain('offline:download-progress', progress);
        },
        onMetadataUpdated: item => sendToMain('offline:metadata-updated', { id: item.id })
    });
    try {
        await offlineDownloadManager.initialize();
    } catch (error) {
        console.error('Initialisation de la bibliothèque hors ligne impossible :', error.message);
        offlineDownloadManager = null;
    }

    // Le bouton Télécharger du site Films passe par l'évènement natif Electron
    // "will-download". On le relie au même gestionnaire Hors ligne que le bouton WariSat.
    filmSiteDownloadCapture = new FilmSiteDownloadCapture({
        getFilmsWebContents: () => filmViewManager?.webContents || null,
        getDownloadManager: () => offlineDownloadManager,
        getOfflineAccess: readOfflineEntitlement,
        getFilmMetadata: webContents => {
            if (!webContents || webContents.isDestroyed?.()) return null;
            return webContents.executeJavaScript(buildFilmMetadataScript(), false);
        },
        onError: error => sendToMain('offline:download-error', error)
    });
    webRequestCoordinator.addHandler('headersReceived', 'signed-film-download-response-headers', details => {
        return filmSiteDownloadCapture?.handleResponseHeaders(details) || {};
    });
    webRequestCoordinator.addHandler('completed', 'signed-film-download-completed', details => {
        filmSiteDownloadCapture?.handleRequestCompleted(details);
        return {};
    });
    webRequestCoordinator.addHandler('errorOccurred', 'signed-film-download-network-error', details => {
        filmSiteDownloadCapture?.handleRequestError(details);
        return {};
    });
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('before-quit', event => {
    headerModifier?.clear();
    adBlockManager?.dispose();
    webRequestCoordinator?.detach();
    filmSiteDownloadCapture?.dispose();
    if (streamProxy) void streamProxy.close();
    if (offlineDownloadManager) void offlineDownloadManager.close();
    if (isQuitting || !mpvManager.current) return;
    event.preventDefault();
    isQuitting = true;
    void mpvManager.stop().then(
        () => app.quit(),
        error => {
            console.error('Arrêt contrôlé de MPV impossible :', error.message);
            app.quit();
        }
    );
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});