const { app, BrowserWindow, ipcMain, session, shell, clipboard, Menu } = require('electron');
const path = require('node:path');
const { existsSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { normalizeHttpUrl } = require('./security/url-validator.cjs');
const { isTrustedMainFrame } = require('./security/ipc-security.cjs');
const { isDirectMediaUrl } = require('./media-url.cjs');
const { isBlockedAdUrl } = require('./ad-block.cjs');
const { DevtoolsMonitor } = require('./network/devtools-monitor.cjs');
const { StreamManager } = require('./streaming/stream-manager.cjs');
const { MpvManager, findMpvExecutable } = require('./mpv/mpv-manager.cjs');
const { TabManager } = require('./navigation/tab-manager.cjs');
const { NavigationManager } = require('./navigation/navigation-manager.cjs');
const { PopupManager } = require('./navigation/popup-manager.cjs');
const { HeaderModifier } = require('./network/header-modifier.cjs');
const { StreamProxy } = require('./streaming/stream-proxy.cjs');

const profile = process.env.WARISAT_PROFILE === 'vypn-lab'
    ? 'vypn-lab'
    : 'standard';
const isVypnLab = profile === 'vypn-lab';

if (isVypnLab) {
    app.setAppUserModelId('com.warisat.tv.beta3lab');
    app.setPath('userData', path.join(app.getPath('appData'), 'Warisat-Beta-3.0-VYPN-Lab'));
    app.commandLine.appendSwitch('use-gpu-in-tests');
    app.commandLine.appendSwitch('ignore-gpu-blacklist');
    app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
    app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
    if (process.platform === 'win32') {
        const mpvReleaseDirectory = app.isPackaged
            ? path.join(process.resourcesPath, 'mpv')
            : path.join(app.getAppPath(), 'build', 'mpv', 'win-x64');
        if (existsSync(path.join(mpvReleaseDirectory, 'mpv.exe'))) {
            process.chdir(mpvReleaseDirectory);
        }
    }
}

let mainWindow;
let mpvWindow;
let monitor;
let streamManager;
let tabManager;
let navigationManager;
let popupManager;
let adBlockEnabled = false;
let isQuitting = false;
let headerModifier;
let streamProxy;

function closeMpvWindow() {
    const window = mpvWindow;
    mpvWindow = null;
    if (window && !window.isDestroyed()) window.close();
}

function getMpvWindowHandle() {
    if (process.platform !== 'win32') return null;
    if (!mainWindow || mainWindow.isDestroyed()) {
        throw new Error('La fenêtre principale doit être ouverte pour intégrer MPV.');
    }
    if (!mpvWindow || mpvWindow.isDestroyed()) {
        const hostWindow = new BrowserWindow({
            parent: mainWindow,
            width: 1024,
            height: 576,
            minWidth: 640,
            minHeight: 360,
            backgroundColor: '#000000',
            autoHideMenuBar: true,
            title: 'Warisat - Lecteur vidéo',
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true
            }
        });
        mpvWindow = hostWindow;
        hostWindow.on('closed', () => {
            if (mpvWindow === hostWindow) mpvWindow = null;
            if (mpvManager.current) void mpvManager.stop();
        });
    }
    return mpvWindow.getNativeWindowHandle();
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
    try {
        return await play();
    } catch (error) {
        closeMpvWindow();
        throw error;
    }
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
            webSecurity: true
        }
    });
    Menu.setApplicationMenu(null);

    const appDocumentUrl = pathToFileURL(path.join(app.getAppPath(), 'index.html')).href;
    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (url !== appDocumentUrl) event.preventDefault();
    });
    mainWindow.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame && url !== appDocumentUrl) event.preventDefault();
    });

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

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
    mainWindow.on('closed', () => {
        monitor?.detach();
        monitor = null;
        tabManager?.destroy();
        tabManager = null;
        navigationManager = null;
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

    return withMpvWindow(() => streamManager.playDetected(stream));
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
    if (typeof action !== 'string' || !['back', 'forward', 'reload'].includes(action)) {
        throw new Error('Commande de navigation invalide.');
    }
    if (action === 'back') navigationManager.goBack();
    if (action === 'forward') navigationManager.goForward();
    if (action === 'reload') navigationManager.reload();
    return { success: true };
});

ipcMain.handle('navigate-tv-url', async (event, value) => {
    assertTrustedFrame(event);
    if (!navigationManager) throw new Error('Le navigateur intégré n’est pas prêt.');
    await navigationManager.navigate(value);
    return { success: true };
});

ipcMain.handle('set-browser-bounds', (event, bounds) => {
    assertTrustedFrame(event);
    tabManager?.setBounds(bounds);
    return { success: true };
});

ipcMain.handle('set-browser-visible', (event, visible) => {
    assertTrustedFrame(event);
    tabManager?.setVisible(Boolean(visible));
    return { success: true };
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

ipcMain.handle('open-external-url', async (event, value) => {
    assertTrustedFrame(event);
    const url = normalizeHttpUrl(value);
    if (!url) throw new Error('Seules les URL HTTP ou HTTPS peuvent être ouvertes.');
    await shell.openExternal(url);
    return { success: true };
});

app.whenReady().then(() => {
    const partition = isVypnLab
        ? 'persist:warisat-beta3-vypn-lab'
        : 'persist:warisat-browser';
    const browserSession = session.fromPartition(partition, { cache: true });
    browserSession.setPermissionRequestHandler((webContents, permission, callback) => {
        const allowed = ['fullscreen', 'videoCapture', 'audioCapture'].includes(permission);
        callback(Boolean(allowed));
    });
    browserSession.setPermissionCheckHandler((_webContents, permission) => {
        return ['fullscreen', 'videoCapture', 'audioCapture'].includes(permission);
    });
    headerModifier = new HeaderModifier(browserSession);
    browserSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
        callback({ cancel: adBlockEnabled && isBlockedAdUrl(details.url) });
    });

    streamManager = new StreamManager({
        mpvManager,
        electronSession: browserSession
    });
    streamProxy = new StreamProxy();
    void streamProxy.start();
    createWindow();

    tabManager = new TabManager({
        browserWindow: mainWindow,
        electronSession: browserSession,
        onViewCreated: view => {
            view.webContents.setWindowOpenHandler(details => popupManager.handlePopup(details));
            view.webContents.on('will-navigate', (event, url) => {
                try {
                    if (!['http:', 'https:'].includes(new URL(url).protocol) && url !== 'about:blank') {
                        event.preventDefault();
                    }
                } catch {
                    event.preventDefault();
                }
            });
            view.webContents.on('will-frame-navigate', (event, url) => {
                try {
                    if (!['http:', 'https:'].includes(new URL(url).protocol)) event.preventDefault();
                } catch {
                    event.preventDefault();
                }
            });
            view.webContents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
                if (isMainFrame && !isInPlace) sendToMain('browser-navigation-started', { url });
            });
            view.webContents.on('did-navigate', (_event, url) => {
                sendToMain('browser-navigation-state', navigationManager.getNavigationState());
                sendToMain('browser-navigation-did-navigate', { url });
            });
            view.webContents.on('did-navigate-in-page', (_event, url) => {
                sendToMain('browser-navigation-state', navigationManager.getNavigationState());
                sendToMain('browser-navigation-did-navigate', { url });
            });
            view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, url, isMainFrame) => {
                if (isMainFrame && errorCode !== -3) {
                    sendToMain('network-load-error', {
                        code: errorCode,
                        description: String(errorDescription || 'Erreur réseau').slice(0, 160),
                        isMainFrame: true
                    });
                }
            });
        },
        onViewActivated: () => {
            if (monitor) monitor.detach();
            const activeView = tabManager.getActiveView();
            if (!activeView) return;
            monitor = new DevtoolsMonitor(activeView.webContents, {
                onMediaDetected: stream => sendToMain('media-stream-detected', stream),
                onError: () => sendToMain('network-monitor-status', { status: 'limited' })
            });
            void monitor.attach();
            sendToMain('browser-navigation-state', navigationManager.getNavigationState());
        }
    });
    navigationManager = new NavigationManager({ tabManager });
    popupManager = new PopupManager({
        tabManager,
        onPopup: request => sendToMain('popup-requested', { ...request, isMedia: false }),
        onMediaPopup: url => monitor?.offerPopup(url)
    });
    tabManager.createTab({ activate: true });
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('before-quit', event => {
    headerModifier?.clear();
    if (streamProxy) void streamProxy.close();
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
