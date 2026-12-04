import { InAppBrowser } from '@capgo/capacitor-inappbrowser';

let activeWebViewId = null;
let activeUrl = null;
let listenersRegistered = false;
let inputQueue = Promise.resolve();

function isAndroid() {
    return window.Capacitor?.getPlatform?.() === 'android';
}

function normalizeUrl(value) {
    const parsed = new URL(String(value || ''), window.location.href);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
        throw new Error('WariSat ne peut ouvrir que des adresses HTTP ou HTTPS.');
    }
    return parsed.href;
}

function emit(name, detail = {}) {
    window.dispatchEvent(new CustomEvent(name, { detail }));
}

function registerListeners() {
    if (listenersRegistered) return;
    listenersRegistered = true;

    void InAppBrowser.addListener('browserPageLoaded', event => {
        emit('warisatNativeBrowserLoaded', { id: event?.id || activeWebViewId, url: activeUrl });
    });

    void InAppBrowser.addListener('browserPageLoadStart', event => {
        emit('warisatNativeBrowserLoadStart', { id: event?.id || activeWebViewId, url: activeUrl });
    });

    void InAppBrowser.addListener('pageLoadError', event => {
        emit('warisatNativeBrowserError', {
            id: event?.id || activeWebViewId,
            url: activeUrl,
            message: 'Le serveur n’a pas pu charger la page dans le navigateur intégré.'
        });
    });

    void InAppBrowser.addListener('urlChangeEvent', event => {
        emit('warisatNativeBrowserUrlChanged', {
            id: event?.id || activeWebViewId,
            url: event?.url || activeUrl
        });
    });

    void InAppBrowser.addListener('closeEvent', event => {
        emit('warisatNativeBrowserClosed', { id: event?.id || activeWebViewId });
        activeWebViewId = null;
        activeUrl = null;
    });

    void InAppBrowser.addListener('consoleMessage', event => {
        const level = String(event?.level || 'log').toLowerCase();
        const logger = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
        logger('[WariSat server]', event?.message || '');
    });
}

async function getBounds() {
    const viewport = document.getElementById('browser-viewport');
    if (!viewport) {
        return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    }
    const rect = viewport.getBoundingClientRect();
    return {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height))
    };
}

async function updateDimensions(bounds) {
    if (!activeWebViewId) return false;
    const next = bounds || await getBounds();
    await InAppBrowser.updateDimensions({ id: activeWebViewId, ...next });
    return true;
}

async function open(value) {
    const url = normalizeUrl(value);
    registerListeners();

    if (activeWebViewId) {
        await InAppBrowser.setUrl({ id: activeWebViewId, url });
        activeUrl = url;
        await updateDimensions();
        await InAppBrowser.sendToBack({ id: activeWebViewId, transparentBackground: true });
        return { success: true, id: activeWebViewId, url };
    }

    const bounds = await getBounds();
    const result = await InAppBrowser.openWebView({
        url,
        ...bounds,
        title: 'WariSat',
        toolbarType: 'blank',
        toBack: true,
        transparentBackground: true,
        persistWebViewData: true,
        captureConsoleLogs: true,
        javascriptBridgeOrigins: []
    });

    if (!result?.id) {
        throw new Error('Le navigateur WebView natif n’a pas pu être initialisé.');
    }

    activeWebViewId = result.id;
    activeUrl = url;
    await InAppBrowser.sendToBack({ id: activeWebViewId, transparentBackground: true });
    await updateDimensions(bounds);
    emit('warisatNativeBrowserOpened', { id: activeWebViewId, url });
    return { success: true, id: activeWebViewId, url };
}

async function close() {
    if (!activeWebViewId) return false;
    const id = activeWebViewId;
    activeWebViewId = null;
    activeUrl = null;
    try {
        await InAppBrowser.close({ id });
    } finally {
        emit('warisatNativeBrowserClosed', { id });
    }
    return true;
}

function enqueueInput(options) {
    if (!activeWebViewId) return Promise.resolve(false);
    const payload = { id: activeWebViewId, ...options };
    inputQueue = inputQueue
        .then(() => InAppBrowser.dispatchInputEvent(payload))
        .then(() => true)
        .catch(error => {
            console.warn('Transmission du geste au navigateur natif impossible :', error);
            return false;
        });
    return inputQueue;
}

async function dispatchKey(key) {
    if (!activeWebViewId) return false;
    const safeKey = JSON.stringify(String(key));
    const keyCodes = {
        ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
        Enter: 13, Escape: 27, Backspace: 8,
        MediaPlayPause: 179, MediaPlay: 179, MediaPause: 179,
        MediaStop: 178, MediaNextTrack: 176, MediaPreviousTrack: 177
    };
    const keyCode = keyCodes[String(key)] || 0;
    const code = JSON.stringify(String(key).startsWith('Arrow') ? String(key) : ({
        Enter: 'Enter', Escape: 'Escape', Backspace: 'Backspace'
    }[String(key)] || String(key)));
    const script = `(() => {
        const key = ${safeKey};
        const code = ${code};
        const keyCode = ${keyCode};
        const target = document.activeElement || document.body || document;
        const dispatch = (type) => {
            const event = new KeyboardEvent(type, {
                key, code, bubbles: true, cancelable: true, composed: true,
                repeat: false
            });
            try {
                Object.defineProperty(event, 'keyCode', { get: () => keyCode });
                Object.defineProperty(event, 'which', { get: () => keyCode });
            } catch (_) {}
            target.dispatchEvent(event);
        };
        dispatch('keydown');
        if (key === 'Enter' || key === ' ') dispatch('keypress');
        dispatch('keyup');
        return true;
    })();`;

    await InAppBrowser.executeScript({ id: activeWebViewId, code: script });
    return true;
}

async function goBack() {
    if (!activeWebViewId) return { canGoBack: false };
    return await InAppBrowser.goBack({ id: activeWebViewId });
}

async function goForward() {
    if (!activeWebViewId) return false;
    await InAppBrowser.executeScript({
        id: activeWebViewId,
        code: 'window.history.forward();'
    });
    return true;
}

async function reload() {
    if (!activeWebViewId) return false;
    await InAppBrowser.reload({ id: activeWebViewId });
    return true;
}

window.WarisatAndroidBrowser = {
    supported: isAndroid(),
    isOpen: () => Boolean(activeWebViewId),
    open,
    close,
    updateDimensions,
    dispatchInput: enqueueInput,
    dispatchKey,
    goBack,
    goForward,
    reload,
    getActiveUrl: () => activeUrl
};
