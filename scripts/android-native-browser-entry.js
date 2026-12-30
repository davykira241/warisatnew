import { InAppBrowser } from '@capgo/capacitor-inappbrowser';
import { App } from '@capacitor/app';
import './android-native-vlc-entry.js';
import { classifyAndroidPopup, isRenderablePopupSignal, BLOCKED_POPUP_HOSTS } from './android/popup-policy.mjs';
import { BraveAdblockManager } from './android/brave-adblock-manager.mjs';
import { buildBraveCosmeticScript, buildBraveGenericCosmeticScript } from './android/brave-cosmetic-runtime.mjs';
import { buildMouseMoveScript, buildRemoteKeyScript } from './android/tv-navigation.mjs';

import { resolveTvSmartPolicy } from './android/tv-smart-controller.mjs';

const initialDeviceProfile = window.__WARISAT_DEVICE_PROFILE__ || {};
function readDeviceProfile() {
    try {
        const raw = window.WarisatNativeUI?.getRuntimeProfile?.();
        const nativeProfile = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (nativeProfile && typeof nativeProfile === 'object') {
            return { ...initialDeviceProfile, ...nativeProfile };
        }
    } catch (error) {
        console.debug('[WariSat] Profil mémoire dynamique indisponible, conservation du profil initial :', error);
    }
    return initialDeviceProfile;
}
const getTvSmartPolicy = () => resolveTvSmartPolicy(readDeviceProfile());
const isLowMemoryTV = () => getTvSmartPolicy().lowMemoryTV === true;
const isCriticalMemoryTV = () => getTvSmartPolicy().memoryPressure === 'critical';

let activeWebViewId = null;
let activeUrl = null;
let rootWebViewId = null;
let adBlockEnabled = true;
let filmsProtectionActive = false;
const popupParents = new Map();
const webViewUrls = new Map();
const genericCosmeticSelectors = new Map();
let listenersRegistered = false;
// Les WebView tactiles doivent recevoir des gestes ordonnés, sans accumuler
// des centaines de touchmove lorsque le pont natif est momentanément lent.
let inputQueue = [];
let inputDispatchInProgress = false;
let pendingMouseMove = null;
let mouseMoveDispatchInProgress = false;
let activeProxyMode = 'off';
let lastAdblockStatusEmitAt = 0;

const braveAdblock = new BraveAdblockManager({
    onStatusChange: () => emit('warisatAndroidAdblockStatusChanged', getAdblockStatus()),
    fetchConcurrency: () => getTvSmartPolicy().fetchConcurrency,
    deferStaleRefresh: () => isLowMemoryTV()
});



function isAndroid() {
    return window.Capacitor?.getPlatform?.() === 'android';
}

function readAdblockSetting() {
    try {
        if (typeof window.getTVSettings === 'function') {
            return Boolean(window.getTVSettings()?.adBlock);
        }
    } catch (error) {
        console.warn('[WariSat] Lecture du réglage anti-publicité impossible :', error);
    }
    return adBlockEnabled;
}

function getProtectionOptions() {
    try {
        const saved = window.getTVSettings?.()?.protectionOptions;
        return {
            ads: typeof saved?.ads === 'boolean' ? saved.ads : true,
            trackers: typeof saved?.trackers === 'boolean' ? saved.trackers : true,
            popups: typeof saved?.popups === 'boolean' ? saved.popups : true
        };
    } catch (error) {
        console.warn('[WariSat] Lecture des options de protection impossible :', error);
        return { ads: true, trackers: true, popups: true };
    }
}

function syncTvDnsAiActivation(optionsOverride = null) {
    const policy = getTvSmartPolicy();
    const options = optionsOverride || getProtectionOptions();
    const enabled = isAndroid() && policy.supported && filmsProtectionActive
        && adBlockEnabled && options.ads;
    try { window.WarisatNativeAdblock?.setDnsAiEnabled?.(enabled); }
    catch (error) { console.warn('[WariSat] Activation DNS adaptative impossible :', error); }
    return enabled;
}

function getAdblockStatus() {
    adBlockEnabled = readAdblockSetting();
    const options = getProtectionOptions();
    const engineStatus = braveAdblock.getStatus();
    return {
        ready: isAndroid(),
        engine: engineStatus.engine,
        engineReady: engineStatus.ready,
        loading: engineStatus.loading,
        error: engineStatus.error,
        categoryReady: engineStatus.categoryReady,
        settings: { enabled: adBlockEnabled, ...options },
        blockedDomains: BLOCKED_POPUP_HOSTS.length,
        loadedLists: engineStatus.loadedLists,
        loadedListSources: engineStatus.loadedListSources,
        totalLists: engineStatus.totalLists,
        failedLists: engineStatus.failedLists,
        failedListDetails: engineStatus.failedListDetails,
        missingLists: engineStatus.missingLists,
        refreshFailedLists: engineStatus.refreshFailedLists,
        resourcesError: engineStatus.resourcesError,
        updatedAt: engineStatus.updatedAt,
        cacheMode: engineStatus.cacheMode,
        cacheEntries: engineStatus.cacheEntries,
        refreshingInBackground: engineStatus.refreshingInBackground,
        inspectedRequests: engineStatus.inspectedRequests,
        blockedRequests: engineStatus.blockedRequests,
        smartPerformance: getTvSmartPolicy(),
        dnsAi: braveAdblock.getDnsAiStatus(),
        scope: filmsProtectionActive
            ? (engineStatus.ready ? 'films-server-only' : 'films-server-fallback')
            : 'inactive-outside-films'
    };
}

async function ensureBraveAdblock() {
    const options = getProtectionOptions();
    if (!isAndroid() || !filmsProtectionActive || !adBlockEnabled || (!options.ads && !options.trackers)) {
        return braveAdblock.getStatus();
    }
    try {
        return await braveAdblock.initialize({ options });
    } catch (error) {
        console.warn('[WariSat] Moteur Brave indisponible, le mode de secours reste disponible :', error);
        emit('warisatAndroidAdblockStatusChanged', getAdblockStatus());
        return braveAdblock.getStatus();
    }
}

async function applyBraveCosmeticFilters(webViewId, pageUrl) {
    // Brave cosmetic work is strictly Films-only. Other servers receive no
    // injected observer, DOM inventory scan, or cosmetic script at all.
    if (!webViewId || !pageUrl || !filmsProtectionActive || !adBlockEnabled) return;
    const options = getProtectionOptions();
    if (!options.ads && !options.trackers) return;
    const hasCosmeticProtection = braveAdblock.getStatus().ready;
    const resources = hasCosmeticProtection
        ? braveAdblock.cosmeticResources(pageUrl, options)
        : null;
    const smartPolicy = getTvSmartPolicy();
    const code = buildBraveCosmeticScript(resources || {}, {
        lowMemory: smartPolicy.lowMemoryTV,
        criticalMemory: smartPolicy.memoryPressure === 'critical'
    });

    try {
        await InAppBrowser.executeScript({ id: webViewId, code });
    } catch (error) {
        console.debug('[WariSat] Application des filtres cosmétiques différée :', error);
    }
}

function clearGenericCosmeticSelectors(webViewId) {
    const prefix = String(webViewId || '') + '|';
    for (const key of genericCosmeticSelectors.keys()) {
        if (key.startsWith(prefix)) genericCosmeticSelectors.delete(key);
    }
}

function readWebViewMessage(event) {
    let payload = event?.detail ?? event?.data ?? event;
    for (let depth = 0; depth < 3 && payload && typeof payload === 'object' && payload.detail; depth += 1) {
        payload = payload.detail;
    }
    if (typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (_) { return null; }
    }
    return payload && typeof payload === 'object' ? payload : null;
}

async function applyBraveGenericCosmeticFilters(event) {
    const payload = readWebViewMessage(event);
    if (payload?.message !== 'warisatBraveDomInventory') return;

    const webViewId = event?.id || event?.webviewId || event?.webViewId || activeWebViewId;
    const pageUrl = typeof payload.pageUrl === 'string'
        ? payload.pageUrl
        : (webViewUrls.get(webViewId) || activeUrl || '');
    if (!webViewId || !pageUrl || !webViewUrls.has(webViewId)) return;

    const knownUrl = webViewUrls.get(webViewId) || '';
    try {
        if (new URL(pageUrl).origin !== new URL(knownUrl).origin) return;
    } catch (_) {
        return;
    }

    const options = getProtectionOptions();
    if (!filmsProtectionActive || !adBlockEnabled || (!options.ads && !options.trackers) || !braveAdblock.getStatus().ready) return;

    const classes = Array.isArray(payload.classes)
        ? payload.classes.filter(value => typeof value === 'string' && value.length > 0 && value.length < 200).slice(0, isLowMemoryTV() ? 2000 : 5000)
        : [];
    const ids = Array.isArray(payload.ids)
        ? payload.ids.filter(value => typeof value === 'string' && value.length > 0 && value.length < 200).slice(0, isLowMemoryTV() ? 2000 : 5000)
        : [];
    const resources = braveAdblock.cosmeticResources(pageUrl, options);
    const exceptions = Array.isArray(payload.exceptions) ? payload.exceptions : (resources?.exceptions || []);
    const selectors = braveAdblock.hiddenClassIdSelectors(classes, ids, exceptions, options);
    if (!selectors.length) return;

    const key = webViewId + '|' + pageUrl;
    let applied = genericCosmeticSelectors.get(key);
    if (!applied) {
        applied = new Set();
        genericCosmeticSelectors.set(key, applied);
    }
    const additions = selectors.filter(selector => !applied.has(selector));
    if (!additions.length) return;
    additions.forEach(selector => applied.add(selector));

    try {
        await InAppBrowser.executeScript({
            id: webViewId,
            code: buildBraveGenericCosmeticScript(Array.from(applied))
        });
    } catch (error) {
        console.debug('[WariSat] Application des sélecteurs génériques Brave différée :', error);
    }
}

async function refreshBraveAdblockFilters() {
    if (!filmsProtectionActive) return getAdblockStatus();
    const currentUrl = activeUrl;
    const options = getProtectionOptions();
    await braveAdblock.initialize({ refresh: true, options });

    if (currentUrl && activeWebViewId) {
        await close();
        await open(currentUrl, { filmsServer: true });
    } else if (currentUrl && !activeWebViewId) {
        await open(currentUrl, { filmsServer: true });
    }

    const status = getAdblockStatus();
    emit('warisatAndroidAdblockStatusChanged', status);
    return status;
}

async function setAdblockEnabled(enabled) {
    const next = Boolean(enabled);
    const previous = adBlockEnabled;
    if (next === previous) return getAdblockStatus();
    adBlockEnabled = next;
    syncTvDnsAiActivation();
    const currentOptions = getProtectionOptions();
    braveAdblock.setOptions({ ads: filmsProtectionActive && next && currentOptions.ads, trackers: filmsProtectionActive && next && currentOptions.trackers });

    try {
        if (filmsProtectionActive && next) await ensureBraveAdblock();
        const currentUrl = filmsProtectionActive ? activeUrl : null;
        if (currentUrl && /^https?:\/\//i.test(currentUrl)) {
            await close();
            await open(currentUrl, { filmsServer: true });
        }
    } catch (error) {
        adBlockEnabled = previous;
        syncTvDnsAiActivation();
        const restoredOptions = getProtectionOptions();
        braveAdblock.setOptions({ ads: filmsProtectionActive && previous && restoredOptions.ads, trackers: filmsProtectionActive && previous && restoredOptions.trackers });
        throw error;
    }

    const status = getAdblockStatus();
    emit('warisatAndroidAdblockStatusChanged', status);
    return status;
}

async function setAdblockOption(key, enabled, previousValue) {
    if (!['ads', 'trackers', 'popups'].includes(key)) {
        throw new Error('Option de protection inconnue : ' + key);
    }
    const storedOptions = getProtectionOptions();
    const previous = {
        ...storedOptions,
        [key]: typeof previousValue === 'boolean' ? previousValue : storedOptions[key]
    };
    const next = { ...storedOptions, [key]: Boolean(enabled) };
    syncTvDnsAiActivation(next);

    try {
        if (key === 'ads' || key === 'trackers') {
            if (filmsProtectionActive && adBlockEnabled && next[key]) {
                const status = await ensureBraveAdblock();
                if (!status.ready || !status.categoryReady?.[key]) {
                    throw new Error(
                        key === 'ads'
                            ? 'Les listes publicitaires ne sont pas prêtes. Actualisez les listes Brave puis réessayez.'
                            : 'Les listes anti-tracking ne sont pas prêtes. Actualisez les listes Brave puis réessayez.'
                    );
                }
            }
            braveAdblock.setOptions({ ads: filmsProtectionActive && adBlockEnabled && next.ads, trackers: filmsProtectionActive && adBlockEnabled && next.trackers });
        }

        const currentUrl = filmsProtectionActive ? activeUrl : null;
        if (filmsProtectionActive && adBlockEnabled && currentUrl && /^https?:\/\//i.test(currentUrl)) {
            await close();
            await open(currentUrl, { filmsServer: true });
        }

        const status = getAdblockStatus();
        emit('warisatAndroidAdblockStatusChanged', status);
        return status;
    } catch (error) {
        braveAdblock.setOptions({ ads: filmsProtectionActive && adBlockEnabled && previous.ads, trackers: filmsProtectionActive && adBlockEnabled && previous.trackers });
        syncTvDnsAiActivation(previous);
        throw error;
    }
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

async function activatePopupWebView(popupId, popupUrl = null) {
    const parentId = popupParents.get(popupId);
    if (!popupId || !parentId || popupId === activeWebViewId) return false;
    try {
        await InAppBrowser.hide({ id: parentId });
        activeWebViewId = popupId;
        const knownUrl = popupUrl || webViewUrls.get(popupId);
        activeUrl = knownUrl && knownUrl !== 'about:blank' ? knownUrl : (webViewUrls.get(parentId) || activeUrl);
        await InAppBrowser.show({ id: popupId });
        await InAppBrowser.sendToBack({ id: popupId, transparentBackground: true });
        await updateDimensions();
        emit('warisatNativeBrowserPopupActivated', { id: popupId, parentId, url: knownUrl || activeUrl, transient: !knownUrl || knownUrl === 'about:blank' });
        return true;
    } catch (error) {
        console.warn('[WariSat] Activation du pop-up du lecteur impossible :', error);
        return false;
    }
}

async function installPopupReadinessWatcher(popupId) {
    if (!popupId) return;
    const code = "(() => { let notified = false; const notify = () => { if (notified || !document.querySelector('video,audio,iframe,canvas,object,embed')) return; if (!window.mobileApp || typeof window.mobileApp.postMessage !== 'function') return; notified = true; window.mobileApp.postMessage({ action: 'warisat-popup-renderable', hasMedia: true }); }; const start = () => { notify(); const root = document.documentElement || document; try { new MutationObserver(notify).observe(root, { childList: true, subtree: true }); } catch (_) {} }; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start(); setTimeout(notify, 250); setTimeout(notify, 1000); })();";
    try { await InAppBrowser.executeScript({ id: popupId, code }); }
    catch (error) { console.debug('[WariSat] Surveillance du lecteur pop-up indisponible :', error); }
}

function registerListeners() {
    if (listenersRegistered) return;
    listenersRegistered = true;

    void InAppBrowser.addListener('browserPageLoaded', event => {
        const id = event?.id || activeWebViewId;
        const url = webViewUrls.get(id) || (id === activeWebViewId ? activeUrl : '');
        emit('warisatNativeBrowserLoaded', { id, url });
        if (id && popupParents.has(id)) void installPopupReadinessWatcher(id);
        void applyBraveCosmeticFilters(id, url);
    });

    void InAppBrowser.addListener('browserPageLoadStart', event => {
        clearGenericCosmeticSelectors(event?.id || activeWebViewId);
        emit('warisatNativeBrowserLoadStart', { id: event?.id || activeWebViewId, url: activeUrl });
    });

    void InAppBrowser.addListener('pageLoadError', event => {
        emit('warisatNativeBrowserError', {
            id: event?.id || activeWebViewId,
            url: activeUrl,
            message: 'Le serveur n’a pas pu charger la page dans le navigateur intégré.'
        });
    });

    void InAppBrowser.addListener('urlChangeEvent', async event => {
        const changedWebViewId = event?.id;
        if (changedWebViewId && event?.url && popupParents.has(changedWebViewId)) {
            const parentId = popupParents.get(changedWebViewId);
            const parentUrl = webViewUrls.get(parentId) || activeUrl;
            const decision = classifyAndroidPopup(event.url, parentUrl, {
                enabled: adBlockEnabled && getProtectionOptions().popups
            });
            if (decision.action === 'block') {
                console.info('[WariSat] Redirection publicitaire de pop-up bloquée :', decision.reason, decision.hostname || event.url);
                emit('warisatNativeBrowserPopupBlocked', {
                    id: changedWebViewId,
                    url: event.url,
                    reason: decision.reason
                });
                void InAppBrowser.close({ id: changedWebViewId }).catch(error => {
                    console.warn('[WariSat] Fermeture du pop-up publicitaire impossible :', error);
                });
                return;
            }

            // A popup may first report about:blank while a player is opening or
            // expanding. Keep the original player visible until it has a real
            // HTTP(S) destination; otherwise a blank WebView covers playback.
            if (decision.action === 'allow-in-app' && changedWebViewId !== activeWebViewId) {
                webViewUrls.set(changedWebViewId, decision.url);
                void activatePopupWebView(changedWebViewId, decision.url);
            }
        }

        if (event?.url && (event.id === activeWebViewId || !event.id)) {
            activeUrl = event.url;
            if (activeWebViewId) webViewUrls.set(activeWebViewId, event.url);
            void applyBraveCosmeticFilters(event.id || activeWebViewId, event.url);
        }
        emit('warisatNativeBrowserUrlChanged', {
            id: event?.id || activeWebViewId,
            url: event?.url || activeUrl
        });
    });

    void InAppBrowser.addListener('popupWindowOpened', async event => {
        const popupId = event?.id;
        const parentId = event?.parentId || activeWebViewId;
        const popupUrl = event?.url || '';
        if (!popupId) return;

        const decision = classifyAndroidPopup(popupUrl, activeUrl, {
            enabled: adBlockEnabled && getProtectionOptions().popups
        });
        if (decision.action === 'block') {
            console.info('[WariSat] Pop-up bloqué :', decision.reason, decision.hostname || popupUrl);
            try { await InAppBrowser.close({ id: popupId }); } catch (_) {}
            emit('warisatNativeBrowserPopupBlocked', { url: popupUrl, reason: decision.reason });
            return;
        }

        if (!parentId || popupId === parentId) {
            try { await InAppBrowser.close({ id: popupId }); } catch (_) {}
            return;
        }

        // Keep legitimate player popups as managed WebViews. A player may use
        // a different origin or start from about:blank before setting its URL.
        popupParents.set(popupId, parentId);
        if (decision.url) webViewUrls.set(popupId, decision.url);

        // about:blank is a temporary shell on many players. Keep it hidden;
        // a later urlChangeEvent will activate it if it navigates to HTTP(S).
        if (decision.action === 'allow-transient' || decision.action === 'defer') {
            void installPopupReadinessWatcher(popupId);
            emit('warisatNativeBrowserPopupOpened', {
                id: popupId, parentId, url: decision.url || popupUrl || null,
                external: false, transient: true, deferred: true
            });
            return;
        }

        try {
            await activatePopupWebView(popupId, decision.url || popupUrl);
            emit('warisatNativeBrowserPopupOpened', {
                id: popupId, parentId, url: decision.url || popupUrl || null,
                external: Boolean(decision.external), transient: decision.action === 'allow-transient'
            });
        } catch (error) {
            console.warn('[WariSat] Impossible d’afficher la fenêtre du lecteur :', error);
            popupParents.delete(popupId);
            // Fallback: load a valid HTTP(S) player URL in the current managed view.
            if (decision.url && decision.url !== 'about:blank') {
                try {
                    await InAppBrowser.setUrl({ id: parentId, url: decision.url });
                    webViewUrls.set(parentId, decision.url);
                    activeWebViewId = parentId;
                    activeUrl = decision.url;
                    await InAppBrowser.show({ id: parentId });
                    await InAppBrowser.sendToBack({ id: parentId, transparentBackground: true });
                    await updateDimensions();
                } catch (fallbackError) {
                    console.warn('[WariSat] Repli de navigation du lecteur impossible :', fallbackError);
                }
            }
            try { await InAppBrowser.close({ id: popupId }); } catch (_) {}
        }
    });

    void InAppBrowser.addListener('closeEvent', event => {
        const closedId = event?.id || activeWebViewId;
        const parentId = popupParents.get(closedId);
        if (parentId) {
            popupParents.delete(closedId);
            webViewUrls.delete(closedId);
            if (activeWebViewId === closedId) {
                activeWebViewId = parentId;
                activeUrl = webViewUrls.get(parentId) || activeUrl;
                void (async () => {
                    await InAppBrowser.show({ id: parentId });
                    await InAppBrowser.sendToBack({ id: parentId, transparentBackground: true });
                    await updateDimensions();
                    emit('warisatNativeBrowserUrlChanged', { id: parentId, url: activeUrl });
                })().catch(error => console.warn('[WariSat] Restauration du serveur impossible :', error));
            }
            emit('warisatNativeBrowserPopupClosed', { id: closedId, parentId });
            return;
        }

        // A close event for a blocked, non-active popup must never clear the main view.
        if (closedId && closedId !== rootWebViewId && closedId !== activeWebViewId) return;
        emit('warisatNativeBrowserClosed', { id: closedId || rootWebViewId });
        activeWebViewId = null;
        activeUrl = null;
        rootWebViewId = null;
        popupParents.clear();
        webViewUrls.clear();
    });

    void InAppBrowser.addListener('consoleMessage', event => {
        const level = String(event?.level || 'log').toLowerCase();
        const logger = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
        logger('[WariSat server]', event?.message || '');
    });

    void InAppBrowser.addListener('messageFromWebview', event => {
        if (isRenderablePopupSignal(event?.detail) && event?.id && popupParents.has(event.id)) {
            void activatePopupWebView(event.id);
        }
        void applyBraveGenericCosmeticFilters(event).catch(error => {
            console.debug('[WariSat] Traitement de l’inventaire cosmétique Brave impossible :', error);
        });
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

async function restoreRootBeforeServerSwitch() {
    if (!rootWebViewId || activeWebViewId === rootWebViewId) return;
    const popupIds = [...popupParents.keys()].reverse();
    // Mark the root active before closing children so their close events cannot
    // accidentally clear the managed browser session.
    popupParents.clear();
    activeWebViewId = rootWebViewId;
    activeUrl = webViewUrls.get(rootWebViewId) || activeUrl;
    for (const id of popupIds) {
        webViewUrls.delete(id);
        try { await InAppBrowser.close({ id }); } catch (_) {}
    }
    await InAppBrowser.show({ id: rootWebViewId });
    await InAppBrowser.sendToBack({ id: rootWebViewId, transparentBackground: true });
    await updateDimensions();
}

async function open(value, { filmsServer = false } = {}) {
    const url = normalizeUrl(value);
    filmsProtectionActive = Boolean(filmsServer);
    adBlockEnabled = readAdblockSetting();
    const protectionOptions = getProtectionOptions();
    syncTvDnsAiActivation(protectionOptions);
    if (!filmsProtectionActive || !adBlockEnabled || (!protectionOptions.ads && !protectionOptions.trackers)) {
        braveAdblock.setOptions({ ads: false, trackers: false });
        await braveAdblock.release();
    }
    registerListeners();
    braveAdblock.setOptions({
        ads: filmsProtectionActive && adBlockEnabled && protectionOptions.ads,
        trackers: filmsProtectionActive && adBlockEnabled && protectionOptions.trackers
    });
    let useBraveNativeFilter = false;
    if (filmsProtectionActive && adBlockEnabled && (protectionOptions.ads || protectionOptions.trackers)) {
        const engineStatus = await ensureBraveAdblock();
        const selectedCategoryReady =
            (protectionOptions.ads && engineStatus.categoryReady?.ads) ||
            (protectionOptions.trackers && engineStatus.categoryReady?.trackers);
        // Le filtrage Brave est exécuté directement dans shouldInterceptRequest via JNI.
        // Ne jamais déléguer toutes les requêtes HTTP(S) au pont JavaScript/proxy.
        useBraveNativeFilter = Boolean(engineStatus.ready && selectedCategoryReady);
    }

    // Keep the lightweight known-ad popup guard available to catalogue servers:
    // their content launchers may open a player window after an advertising redirect.
    // The full Brave request engine and cosmetic filtering remain Films-only.
    const requestedProxyMode = filmsProtectionActive && useBraveNativeFilter
        ? 'brave-native'
        : (adBlockEnabled && protectionOptions.popups ? 'popup-guard' : 'off');

    // Une WebView existante conserve les règles de proxy définies à sa création.
    // On la recrée uniquement lorsque le mode de protection change.
    if (activeWebViewId && activeProxyMode !== requestedProxyMode) {
        await close();
    }

    await restoreRootBeforeServerSwitch();

    if (activeWebViewId) {
        await InAppBrowser.setUrl({ id: activeWebViewId, url });
        activeUrl = url;
        webViewUrls.set(activeWebViewId, url);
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
        openBlankTargetInWebView: true,
        preventDeeplink: true,
        activeNativeNavigationForWebview: true,
        allowWebViewFullscreen: true,
        enableZoom: false,
        textZoom: 100,
        // Empty rules keep normal WebView networking; Brave filtering runs in native JNI.
        outboundProxyRules: [],
        javascriptBridgeOrigins: []
    });

    if (!result?.id) {
        throw new Error('Le navigateur WebView natif n’a pas pu être initialisé.');
    }

    activeWebViewId = result.id;
    rootWebViewId = result.id;
    activeUrl = url;
    activeProxyMode = requestedProxyMode;
    webViewUrls.set(result.id, url);
    await InAppBrowser.sendToBack({ id: activeWebViewId, transparentBackground: true });
    await updateDimensions(bounds);
    void applyBraveCosmeticFilters(activeWebViewId, url);
    emit('warisatNativeBrowserOpened', { id: activeWebViewId, url });
    return { success: true, id: activeWebViewId, url };
}

async function close() {
    if (!activeWebViewId && !rootWebViewId) return false;
    const ids = [...popupParents.keys()].reverse();
    for (const id of ids) {
        try { await InAppBrowser.close({ id }); } catch (_) {}
    }
    const rootId = rootWebViewId || activeWebViewId;
    if (rootId) {
        try { await InAppBrowser.close({ id: rootId }); } catch (_) {}
    }
    activeWebViewId = null;
    activeUrl = null;
    rootWebViewId = null;
    activeProxyMode = 'off';
    popupParents.clear();
    webViewUrls.clear();
    emit('warisatNativeBrowserClosed', { id: rootId });
    return true;
}

function pumpInputQueue() {
    if (inputDispatchInProgress || !activeWebViewId || inputQueue.length === 0) return;
    const payload = inputQueue.shift();
    inputDispatchInProgress = true;

    Promise.resolve(InAppBrowser.dispatchInputEvent(payload))
        .catch(error => {
            console.warn('Transmission du geste au navigateur natif impossible :', error);
        })
        .finally(() => {
            inputDispatchInProgress = false;
            pumpInputQueue();
        });
}

function enqueueInput(options) {
    if (!activeWebViewId) return Promise.resolve(false);
    const payload = { id: activeWebViewId, ...options };

    // Un déplacement tactile intermédiaire peut être remplacé par le plus
    // récent : cela conserve le dernier point du doigt et évite la latence.
    if (payload.type === 'touchmove') {
        const last = inputQueue[inputQueue.length - 1];
        if (last?.type === 'touchmove' && last.id === payload.id) {
            inputQueue[inputQueue.length - 1] = payload;
        } else {
            inputQueue.push(payload);
        }
    } else if (payload.type === 'scroll') {
        const last = inputQueue[inputQueue.length - 1];
        if (last?.type === 'scroll' && last.id === payload.id) {
            last.x = payload.x;
            last.y = payload.y;
            last.deltaX = Math.max(-480, Math.min(480, (last.deltaX || 0) + (payload.deltaX || 0)));
            last.deltaY = Math.max(-480, Math.min(480, (last.deltaY || 0) + (payload.deltaY || 0)));
        } else {
            inputQueue.push(payload);
        }
    } else {
        // Les événements tactiles structurants et les clics conservent leur ordre.
        inputQueue.push(payload);
    }

    pumpInputQueue();
    return Promise.resolve(true);
}

async function flushPendingMouseMove() {
    if (mouseMoveDispatchInProgress || !pendingMouseMove || !activeWebViewId) return;
    const point = pendingMouseMove;
    const targetId = activeWebViewId;
    pendingMouseMove = null;
    mouseMoveDispatchInProgress = true;
    try {
        await InAppBrowser.executeScript({
            id: targetId,
            code: buildMouseMoveScript(point.x, point.y)
        });
    } catch (error) {
        console.debug('[WariSat] Transmission du pointeur souris différée :', error);
    } finally {
        mouseMoveDispatchInProgress = false;
        if (pendingMouseMove && activeWebViewId) void flushPendingMouseMove();
    }
}

function enqueueMouseMove(x, y) {
    if (!activeWebViewId) return false;
    const width = Math.max(1, window.innerWidth || 1);
    const height = Math.max(1, window.innerHeight || 1);
    pendingMouseMove = {
        x: Math.max(0, Math.min(width, Number(x) || 0)),
        y: Math.max(0, Math.min(height, Number(y) || 0))
    };
    void flushPendingMouseMove();
    return true;
}

async function dispatchKey(key, repeatCount = 0, action = 'down') {
    if (!activeWebViewId) return false;
    const script = buildRemoteKeyScript(key, repeatCount, action);
    await InAppBrowser.executeScript({ id: activeWebViewId, code: script });
    return true;
}
async function goBack() {
    if (!activeWebViewId) return { canGoBack: false };
    const result = await InAppBrowser.goBack({ id: activeWebViewId });
    if (!result?.canGoBack && popupParents.has(activeWebViewId)) {
        await InAppBrowser.close({ id: activeWebViewId });
        return { canGoBack: true, closedPopup: true };
    }
    return result;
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


function forwardWarisatAuthDeepLink(rawUrl) {
    const url = String(rawUrl || '');
    if (!url) return false;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'com.warisat.android:' ||
            parsed.hostname !== 'auth' ||
            parsed.pathname !== '/callback') return false;
        window.__WARISAT_PENDING_AUTH_DEEP_LINK__ = parsed.href;
        emit('warisatAuthDeepLink', { url: parsed.href });
        return true;
    } catch (error) {
        console.warn('[WariSat] Lien de confirmation ignoré :', error);
        return false;
    }
}

if (isAndroid()) {
    void App.addListener('appUrlOpen', event => {
        forwardWarisatAuthDeepLink(event?.url);
    }).catch(error => console.warn('[WariSat] Écoute des liens profonds indisponible :', error));
    void App.getLaunchUrl().then(result => {
        if (result?.url) forwardWarisatAuthDeepLink(result.url);
    }).catch(error => console.warn('[WariSat] Lecture du lien de lancement impossible :', error));
}

window.WarisatTvSmartAI = {
    supported: getTvSmartPolicy().supported,
    getStatus: () => ({
        ...getTvSmartPolicy(),
        adblock: {
            enabled: adBlockEnabled,
            filmsProtectionActive,
            ready: braveAdblock.getStatus().ready,
            loadedLists: braveAdblock.getStatus().loadedLists,
            totalLists: braveAdblock.getStatus().totalLists
        },
        dnsAi: braveAdblock.getDnsAiStatus()
        }
    })
};

window.WarisatAndroidBrowser = {
    supported: isAndroid(),
    getAdblockStatus,
    getDnsAiStatus: () => braveAdblock.getDnsAiStatus(),
    allowDnsDomain: domain => braveAdblock.allowDnsDomain(domain),
    setAdblockEnabled,
    setAdblockOption,
    refreshFilters: refreshBraveAdblockFilters,
    isOpen: () => Boolean(activeWebViewId),
    open,
    close,
    updateDimensions,
    dispatchInput: enqueueInput,
    dispatchMouseMove: enqueueMouseMove,
    dispatchKey,
    goBack,
    goForward,
    reload,
    getActiveUrl: () => activeUrl
};


// Précharge les listes pendant que l'interface est disponible, si la protection
// était déjà activée lors du précédent lancement.
// Les listes Brave ne sont chargées qu'à l'ouverture du serveur Films.
// Aucun préchargement publicitaire n'est effectué au démarrage de WariSat.
