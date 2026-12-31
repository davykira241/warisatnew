'use strict';

const path = require('node:path');
const { AdblockSettings } = require('./adblock-settings.cjs');
const { isSignedFilmDownloadUrl } = require('../offline/signed-film-download-url.cjs');
const { FilterListManager } = require('./filter-list-manager.cjs');
const { WhitelistManager } = require('./whitelist-manager.cjs');
const { StatisticsManager } = require('./statistics-manager.cjs');
const { isKnownAdRedirectUrl } = require('./ad-domain-rules.cjs');

const COSMETIC_FILTERS_CHANNEL = 'warisat:brave-adblock:get-cosmetic-resources';
const EMPTY_COSMETICS = Object.freeze({ selectors: [], injectedScript: '' });

function getTopFrameUrl(details) {
    let frame = details.frame;
    while (frame?.parent) frame = frame.parent;
    return frame?.url || details.referrer || '';
}

function mapElectronRequestType(resourceType) {
    switch (String(resourceType || '').toLowerCase()) {
        case 'mainframe':
        case 'main_frame':
        case 'document':
            return 'document';
        case 'subframe':
        case 'sub_frame':
        case 'subdocument':
            return 'subdocument';
        case 'xhr':
        case 'fetch':
        case 'xmlhttprequest':
            return 'xmlhttprequest';
        case 'stylesheet':
            return 'stylesheet';
        case 'script':
            return 'script';
        case 'image':
        case 'imageset':
            return 'image';
        case 'media':
            return 'media';
        case 'font':
            return 'font';
        case 'object':
        case 'object_subrequest':
            return 'object';
        case 'ping':
        case 'beacon':
            return 'ping';
        case 'websocket':
            return 'websocket';
        case 'csp_report':
            return 'csp_report';
        default:
            return 'other';
    }
}

function getEngineResult(engine, url, sourceUrl, requestType, method = 'GET') {
    const result = engine.check(
        url,
        sourceUrl || '',
        requestType,
        String(method || 'GET').toLowerCase(),
        true
    );

    if (typeof result === 'boolean') {
        return { shouldBlock: result, rewrittenUrl: null };
    }

    return {
        shouldBlock: Boolean(result?.should_block),
        rewrittenUrl: typeof result?.rewritten_url === 'string' ? result.rewritten_url : null,
        redirect: typeof result?.redirect === 'string' ? result.redirect : null
    };
}

class AdblockManager {
    constructor({
        electronSession,
        ipcMain,
        webRequestCoordinator,
        userDataPath,
        onError = console.error,
        onStatusChange = () => {},
        allowSignedDownloadRequest = () => false,
        filterListManager
    }) {
        this.session = electronSession;
        this.ipcMain = ipcMain;
        this.coordinator = webRequestCoordinator;
        this.onError = onError;
        this.onStatusChange = onStatusChange;
        this.allowSignedDownloadRequest = typeof allowSignedDownloadRequest === 'function'
            ? allowSignedDownloadRequest
            : () => false;
        const adblockDirectory = path.join(userDataPath, 'adblock');
        this.settings = new AdblockSettings(path.join(adblockDirectory, 'settings.json'));
        this.whitelist = new WhitelistManager(path.join(adblockDirectory, 'whitelist.json'));
        this.filterLists = filterListManager || new FilterListManager({
            cacheDirectory: path.join(adblockDirectory, 'filters'),
            onWarning: message => this.onError(new Error(message), 'brave-filter-cache')
        });
        this.statistics = new StatisticsManager();
        this.engines = null;
        this.ready = false;
        this.error = null;
        this.removeHandlers = [];
        this.antiPopupPreloadScriptId = null;
        this.cosmeticMessageListener = this.handleCosmeticRequest.bind(this);
    }

    async initialize() {
        await Promise.all([this.settings.load(), this.whitelist.load()]);
        this.engines = await this.filterLists.load();
        this.registerCosmeticFilters();
        this.removeHandlers.push(
            this.coordinator.addHandler('beforeRequest', 'brave-adblock', details => this.onBeforeRequest(details))
        );
        this.ready = true;
        this.error = null;
        return this.getStatus();
    }

    registerCosmeticFilters() {
        this.syncAntiPopupPreload();
        this.ipcMain.on(COSMETIC_FILTERS_CHANNEL, this.cosmeticMessageListener);
    }

    syncAntiPopupPreload() {
        const shouldEnable = this.settings.value.enabled &&
            (this.settings.value.popups || this.settings.value.ads || this.settings.value.trackers);

        if (shouldEnable && this.antiPopupPreloadScriptId === null) {
            this.antiPopupPreloadScriptId = this.session.registerPreloadScript({
                type: 'frame',
                filePath: path.join(__dirname, 'anti-popup-preload.cjs')
            });
        } else if (!shouldEnable && this.antiPopupPreloadScriptId !== null) {
            this.session.unregisterPreloadScript(this.antiPopupPreloadScriptId);
            this.antiPopupPreloadScriptId = null;
        }
    }

    handleCosmeticRequest(event, url, classes = [], ids = []) {
        if (event.sender.session !== this.session) {
            event.returnValue = EMPTY_COSMETICS;
            return;
        }
        event.returnValue = this.getCosmeticResources(url, classes, ids);
    }

    getCosmeticResources(value, classes = [], ids = []) {
        if (!this.isCosmeticsEnabled(value)) return EMPTY_COSMETICS;

        let parsedUrl;
        try {
            parsedUrl = new URL(value);
        } catch {
            return EMPTY_COSMETICS;
        }
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) return EMPTY_COSMETICS;

        const selectors = new Set();
        const proceduralActions = new Set();
        const injectedScripts = [];

        for (const category of ['ads', 'trackers']) {
            if (!this.settings.value[category] || !this.engines?.[category]) continue;
            const engine = this.engines[category];
            const resources = engine.urlCosmeticResources(parsedUrl.href);

            for (const action of resources.procedural_actions || []) {
                if (typeof action === 'string' && action.length < 10000) proceduralActions.add(action);
            }

            for (const selector of resources.hide_selectors || []) {
                if (typeof selector === 'string' && selector.length > 0 && selector.length < 1000) {
                    selectors.add(selector);
                }
            }

            if (!resources.generichide && Array.isArray(classes) && Array.isArray(ids)) {
                const classNames = classes.slice(0, 5000).filter(value => typeof value === 'string');
                const idNames = ids.slice(0, 5000).filter(value => typeof value === 'string');
                const genericSelectors = engine.hiddenClassIdSelectors(
                    classNames,
                    idNames,
                    resources.exceptions || []
                );
                for (const selector of genericSelectors || []) {
                    if (typeof selector === 'string' && selector.length > 0 && selector.length < 1000) {
                        selectors.add(selector);
                    }
                }
            }

            if (typeof resources.injected_script === 'string' && resources.injected_script.trim()) {
                injectedScripts.push(resources.injected_script);
            }
        }

        return {
            selectors: Array.from(selectors).slice(0, 3000),
            injectedScript: injectedScripts.join('\n'),
            proceduralActions: Array.from(proceduralActions).slice(0, 500)
        };
    }

    async onBeforeRequest(details) {
        if (!this.ready || !this.settings.value.enabled) return {};
        // Exception minimale : URL signée /dl/ et identifiant du WebContents Films uniquement.
        if (isSignedFilmDownloadUrl(details.url) && this.allowSignedDownloadRequest(details)) return {};

        const sourceUrl = getTopFrameUrl(details) || details.referrer || '';
        if (sourceUrl && this.whitelist.has(sourceUrl)) return {};

        if (this.settings.value.ads && isKnownAdRedirectUrl(details.url)) {
            this.statistics.record('ads');
            this.onStatusChange(this.getStatus());
            return { cancel: true };
        }

        const requestType = mapElectronRequestType(details.resourceType);
        const method = details.method || 'GET';

        for (const category of ['ads', 'trackers']) {
            if (!this.settings.value[category]) continue;
            const engine = this.engines?.[category];
            if (!engine) continue;

            const match = getEngineResult(engine, details.url, sourceUrl, requestType, method);

            if (match.shouldBlock) {
                this.statistics.record(category);
                this.onStatusChange(this.getStatus());
                // Unresolved resource replacement bodies are cancelled rather than
                // allowing the advertising request through. Legitimate media URLs
                // without a matching rule remain untouched.
                return { cancel: true };
            }

            if (match.rewrittenUrl && match.rewrittenUrl !== details.url) {
                return { redirectURL: match.rewrittenUrl };
            }
        }

        return {};
    }

    isCosmeticsEnabled(url) {
        if (!this.ready || !this.settings.value.enabled || (!this.settings.value.ads && !this.settings.value.trackers)) return false;
        return !this.whitelist.has(url);
    }

    async setOption(key, enabled) {
        if (!this.ready) throw new Error('Le moteur Brave n’est pas prêt.');
        await this.settings.set(key, enabled);
        if (key === 'enabled' || key === 'popups' || key === 'ads' || key === 'trackers') {
            this.syncAntiPopupPreload();
        }
        return this.getStatus();
    }

    async setWhitelisted(domain, allowed) {
        if (!this.ready) throw new Error('Le moteur Brave n’est pas prêt.');
        await this.whitelist.set(domain, allowed);
        return this.getStatus();
    }

    async refreshFilters() {
        if (!this.ready) return this.initialize();
        const engines = await this.filterLists.load({ refresh: true });
        this.engines = engines;
        return this.getStatus();
    }

    shouldBlockPopup(url, sourceUrl = '') {
        if (!this.ready || !this.settings.value.enabled || !this.settings.value.popups ||
            this.whitelist.has(sourceUrl)) return false;

        if (this.settings.value.ads && isKnownAdRedirectUrl(url)) {
            this.statistics.record('popups');
            this.onStatusChange(this.getStatus());
            return true;
        }

        for (const category of ['ads', 'trackers']) {
            if (!this.settings.value[category] || !this.engines?.[category]) continue;
            const match = getEngineResult(
                this.engines[category],
                url,
                sourceUrl,
                'document',
                'GET'
            );
            if (match.shouldBlock) {
                this.statistics.record('popups');
                this.onStatusChange(this.getStatus());
                return true;
            }
        }
        return false;
    }

    getStatus() {
        return {
            ready: this.ready,
            error: this.error,
            settings: this.settings.get(),
            whitelist: this.whitelist.list(),
            engine: 'Brave adblock-rust',
            filters: this.filterLists.getStatus(),
            statistics: this.statistics.getSnapshot()
        };
    }

    dispose() {
        for (const remove of this.removeHandlers.splice(0)) remove();
        if (this.antiPopupPreloadScriptId !== null) {
            this.session.unregisterPreloadScript(this.antiPopupPreloadScriptId);
            this.antiPopupPreloadScriptId = null;
        }
        this.ipcMain.removeListener(COSMETIC_FILTERS_CHANNEL, this.cosmeticMessageListener);
        this.ready = false;
    }
}

module.exports = {
    AdblockManager,
    getTopFrameUrl,
    mapElectronRequestType,
    getEngineResult,
    COSMETIC_FILTERS_CHANNEL
};
