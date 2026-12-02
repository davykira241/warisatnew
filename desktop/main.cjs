const { app, BrowserWindow, ipcMain, session, shell, clipboard } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { normalizeHttpUrl } = require('./security/url-validator.cjs');
const { isTrustedMainFrame } = require('./security/ipc-security.cjs');
const { isDirectMediaUrl } = require('./media-url.cjs');
const { isBlockedAdUrl } = require('./ad-block.cjs');
const { DevtoolsMonitor } = require('./network/devtools-monitor.cjs');
const { StreamManager } = require('./streaming/stream-manager.cjs');
const { MpvManager, findMpvExecutable } = require('./mpv/mpv-manager.cjs');

let mainWindow;
let monitor;
let streamManager;
let adBlockEnabled = false;
let isQuitting = false;
const mpvManager = new MpvManager({
    executable: findMpvExecutable({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath
    }),
    onStateChange: state => sendToMain('mpv-state-changed', state)
});
function assertTrustedFrame(event) {
    if (!isTrustedMainFrame(event, mainWindow?.webContents)) {
        throw new Error('Requête de l’application non autorisée.');
    }
}

function sendToMain(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function playStream(url) {
    return streamManager.playManual(url);
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 800,
        minHeight: 500,
        backgroundColor: '#050507',
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true
        }
    });

    monitor = new DevtoolsMonitor(mainWindow.webContents, {
        onMediaDetected: stream => sendToMain('media-stream-detected', stream),
        onError: () => sendToMain('network-monitor-status', { status: 'limited' })
    });
    void monitor.attach();

    const appDocumentUrl = pathToFileURL(path.join(app.getAppPath(), 'index.html')).href;
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (url !== appDocumentUrl) event.preventDefault();
    });
    mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame && url !== appDocumentUrl) event.preventDefault();
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        const normalizedUrl = normalizeHttpUrl(url);
        if (normalizedUrl) {
            if (isDirectMediaUrl(normalizedUrl)) {
                monitor?.offerPopup(normalizedUrl);
            } else {
                sendToMain('popup-requested', { url: normalizedUrl, isMedia: false });
            }
        }
        return { action: 'deny' };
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
    mainWindow.on('closed', () => {
        monitor?.detach();
        monitor = null;
        mainWindow = null;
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
    const stream = monitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible. Rechargez la page et réessayez.');

    return streamManager.playDetected(stream);
});

ipcMain.handle('copy-detected-stream', (event, streamId) => {
    assertTrustedFrame(event);
    if (typeof streamId !== 'string' || streamId.length > 64) {
        throw new Error('La référence du flux vidéo est invalide.');
    }
    const stream = monitor?.detector.get(streamId);
    if (!stream) throw new Error('Ce flux n’est plus disponible.');
    clipboard.writeText(stream.url);
    return { success: true };
});

ipcMain.handle('mpv-command', async (event, command) => {
    assertTrustedFrame(event);
    return mpvManager.command(command);
});

ipcMain.handle('mpv-status', event => {
    assertTrustedFrame(event);
    return { playing: Boolean(mpvManager.current) };
});

ipcMain.handle('set-ad-block-enabled', (event, enabled) => {
    assertTrustedFrame(event);
    if (typeof enabled !== 'boolean') {
        throw new Error('Le réglage du bloqueur doit être booléen.');
    }
    adBlockEnabled = enabled;
    return { enabled: adBlockEnabled };
});

ipcMain.handle('navigate-tv-frame', async (event, action) => {
    assertTrustedFrame(event);
    const commands = {
        back: 'history.back()',
        forward: 'history.forward()',
        reload: 'location.reload()'
    };
    if (typeof action !== 'string' || !Object.hasOwn(commands, action)) {
        throw new Error('Commande de navigation invalide.');
    }

    const frame = event.sender.mainFrame.frames.find(child => child.name === 'tv-frame');
    if (!frame) throw new Error('Le cadre du serveur TV est indisponible.');
    await frame.executeJavaScript(commands[action], true);
    return { success: true };
});

ipcMain.handle('open-external-url', async (event, value) => {
    assertTrustedFrame(event);
    const url = normalizeHttpUrl(value);
    if (!url) throw new Error('Seules les URL HTTP ou HTTPS peuvent être ouvertes.');
    await shell.openExternal(url);
    return { success: true };
});

app.whenReady().then(() => {
    streamManager = new StreamManager({
        mpvManager,
        electronSession: session.defaultSession
    });
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
        callback({ cancel: adBlockEnabled && isBlockedAdUrl(details.url) });
    });
    createWindow();
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('before-quit', event => {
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
