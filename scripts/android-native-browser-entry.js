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
        if (event?.url && (event.id === activeWebViewId || !event.id)) {
            activeUrl = event.url;
        }
        emit('warisatNativeBrowserUrlChanged', {
            id: event?.id || activeWebViewId,
            url: event?.url || activeUrl
        });
    });

    void InAppBrowser.addListener('popupWindowOpened', async event => {
        const popupId = event?.id;
        const popupUrl = event?.url;
        if (!popupId) return;

        try {
            let sameOriginTarget = null;
            if (popupUrl && activeUrl) {
                const currentPage = new URL(activeUrl);
                const popupPage = new URL(popupUrl, currentPage.href);

                // Never let an unknown external popup replace the server page.
                // Same-origin popups remain inside the current WariSat WebView.
                if (
                    (popupPage.protocol === 'https:' || popupPage.protocol === 'http:') &&
                    popupPage.origin === currentPage.origin
                ) {
                    sameOriginTarget = popupPage.href;
                } else if (popupPage.protocol === 'https:' || popupPage.protocol === 'http:') {
                    console.info('[WariSat] Pop-up externe ignoré :', popupPage.origin);
                }
            }

            if (sameOriginTarget && activeWebViewId && event.parentId === activeWebViewId) {
                await InAppBrowser.setUrl({ id: activeWebViewId, url: sameOriginTarget });
                activeUrl = sameOriginTarget;
                emit('warisatNativeBrowserUrlChanged', { id: activeWebViewId, url: sameOriginTarget });
            }

            // Close every secondary window; never show a separate browser window.
            await InAppBrowser.close({ id: popupId });
        } catch (error) {
            console.warn('Traitement du nouvel onglet Android impossible :', error);
            try { await InAppBrowser.close({ id: popupId }); } catch (_) {}
        }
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
        enabledSafeTopMargin: false,
        enabledSafeBottomMargin: false,
        persistWebViewData: true,
        captureConsoleLogs: true,
        hiddenPopupWindow: true,
        activeNativeNavigationForWebview: true,
        allowWebViewFullscreen: true,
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
    const script = [
        '(() => {',
        '  const key = ' + safeKey + ';',
        '  const target = document.activeElement || document.body || document;',
        '  const editing = target && (target.matches?.("input, textarea, select, [contenteditable=true]") || target.isContentEditable);',
        '  const keyCodeMap = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, MediaPlayPause: 179, MediaPlay: 179, MediaPause: 179, MediaStop: 178, MediaNextTrack: 176, MediaPreviousTrack: 177 };',
        '  const keyCode = keyCodeMap[key] || 0;',
        '  const code = key.startsWith("Arrow") ? key : key;',
        '  const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, composed: true, repeat: false });',
        '  try { Object.defineProperty(event, "keyCode", { get: () => keyCode }); Object.defineProperty(event, "which", { get: () => keyCode }); } catch (_) {}',
        '  target.dispatchEvent(event);',
        '  const up = new KeyboardEvent("keyup", { key, code, bubbles: true, cancelable: true, composed: true });',
        '  target.dispatchEvent(up);',
        '  if (event.defaultPrevented) return true;',
        '  const focusable = Array.from(document.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex=\"-1\"]), video[controls]"))',
        '    .filter(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden" && !element.closest("[aria-hidden=\"true\"]"));',
        '  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key) && !editing) {',
        '    if (!focusable.length) return true;',
        '    const current = focusable.includes(document.activeElement) ? document.activeElement : null;',
        '    if (!current) { focusable[0].focus({ preventScroll: true }); return true; }',
        '    const from = current.getBoundingClientRect();',
        '    const cx = from.left + from.width / 2;',
        '    const cy = from.top + from.height / 2;',
        '    let best = null;',
        '    let bestScore = Infinity;',
        '    for (const element of focusable) {',
        '      if (element === current) continue;',
        '      const rect = element.getBoundingClientRect();',
        '      const x = rect.left + rect.width / 2;',
        '      const y = rect.top + rect.height / 2;',
        '      const dx = x - cx;',
        '      const dy = y - cy;',
        '      const primary = key === "ArrowRight" ? dx : key === "ArrowLeft" ? -dx : key === "ArrowDown" ? dy : -dy;',
        '      if (primary <= 1) continue;',
        '      const secondary = key === "ArrowRight" || key === "ArrowLeft" ? Math.abs(dy) : Math.abs(dx);',
        '      const score = primary + secondary * 1.6 + Math.hypot(dx, dy) * 0.04;',
        '      if (score < bestScore) { best = element; bestScore = score; }',
        '    }',
        '    if (best) best.focus({ preventScroll: true });',
        '    return true;',
        '  }',
        '  if (key === "Enter" && !editing) {',
        '    const active = document.activeElement;',
        '    if (active && active !== document.body && typeof active.click === "function") active.click();',
        '    return true;',
        '  }',
        '  if (key.startsWith("Media")) {',
        '    const video = document.querySelector("video");',
        '    if (video) {',
        '      if (key === "MediaPlay" || (key === "MediaPlayPause" && video.paused)) void video.play().catch(() => {});',
        '      else if (key === "MediaPause" || key === "MediaStop" || key === "MediaPlayPause") video.pause();',
        '      if (key === "MediaStop") { try { video.currentTime = 0; } catch (_) {} }',
        '      return true;',
        '    }',
        '  }',
        '  return true;',
        '})();'
    ].join("\n");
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
