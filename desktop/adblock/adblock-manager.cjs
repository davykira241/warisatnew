const path = require('node:path');
const { Request } = require('@ghostery/adblocker-electron');
const { AdblockSettings } = require('./adblock-settings.cjs');
const { FilterListManager } = require('./filter-list-manager.cjs');
const { WhitelistManager } = require('./whitelist-manager.cjs');
const { StatisticsManager } = require('./statistics-manager.cjs');
const { isKnownAdRedirectUrl } = require('./ad-domain-rules.cjs');

const COSMETIC_FILTERS_CHANNEL = '@ghostery/adblocker/inject-cosmetic-filters';
const MUTATION_OBSERVER_CHANNEL = '@ghostery/adblocker/is-mutation-observer-enabled';
const STREAMING_RESOURCE = /\.(?:m3u8|mpd|m4s|ts|m2ts|aac|ac3|eac3|dts)(?:$|[?#])/i;

function runBlocker(blocker, details) {
    return new Promise((resolve, reject) => {
        try {
            blocker.onBeforeRequest(details, resolve);
        } catch (error) {
            reject(error);
        }
    });
}

function getTopFrameUrl(details) {
    let frame = details.frame;
    while (frame?.parent) frame = frame.parent;
    return frame?.url || details.referrer || '';
}

function isStreamingRequest(details) {
    return String(details.resourceType || '').toLowerCase() === 'media' ||
        STREAMING_RESOURCE.test(details.url);
}

class AdblockManager {
    constructor({
        electronSession,
        ipcMain,
        webRequestCoordinator,
        userDataPath,
        onError = console.error,
        onStatusChange = () => {},
        filterListManager
    }) {
        this.session = electronSession;
        this.ipcMain = ipcMain;
        this.coordinator = webRequestCoordinator;
        this.onError = onError;
        this.onStatusChange = onStatusChange;
        const adblockDirectory = path.join(userDataPath, 'adblock');
        this.settings = new AdblockSettings(path.join(adblockDirectory, 'settings.json'));
        this.whitelist = new WhitelistManager(path.join(adblockDirectory, 'whitelist.json'));
        this.filterLists = filterListManager || new FilterListManager({
            cacheDirectory: path.join(adblockDirectory, 'filters'),
            onWarning: message => this.onError(new Error(message), 'filter-cache')
        });
        this.statistics = new StatisticsManager();
        this.engines = null;
        this.ready = false;
        this.error = null;
        this.removeHandlers = [];
        this.preloadScriptId = null;
    }

    async initialize() {
        await Promise.all([this.settings.load(), this.whitelist.load()]);
        this.engines = await this.filterLists.load();
        this.registerCosmeticFilters();
        this.removeHandlers.push(
            this.coordinator.addHandler('beforeRequest', 'ghostery-adblock', details => this.onBeforeRequest(details)),
            this.coordinator.addHandler('headersReceived', 'ghostery-csp', details => this.onHeadersReceived(details))
        );
        this.ready = true;
        this.error = null;
        return this.getStatus();
    }

    registerCosmeticFilters() {
        const preloadPath = require.resolve('@ghostery/adblocker-electron-preload');
        this.preloadScriptId = this.session.registerPreloadScript({
            type: 'frame',
            filePath: preloadPath
        });
        this.ipcMain.handle(COSMETIC_FILTERS_CHANNEL, async (event, url, message) => {
            if (event.sender.session !== this.session || !this.isCosmeticsEnabled(url)) return;
            await Promise.all(this.activeEngines().map(engine =>
                engine.onInjectCosmeticFilters(event, url, message)
            ));
        });
        this.ipcMain.handle(MUTATION_OBSERVER_CHANNEL, event => {
            if (event.sender.session !== this.session) return false;
            return this.settings.value.enabled && this.settings.value.ads;
        });
    }

    async onBeforeRequest(details) {
        if (!this.ready || !this.settings.value.enabled) return {};
        if (this.whitelist.has(getTopFrameUrl(details))) return {};

        // Protection prioritaire contre les domaines de redirection publicitaire connus.
        // Cette vérification précède l'exception des flux vidéo afin qu'un redirecteur
        // publicitaire ne puisse pas se faire passer pour une ressource média.
        if (isKnownAdRedirectUrl(details.url)) {
            this.statistics.record('ads');
            this.onStatusChange(this.getStatus());
            return { cancel: true };
        }

        if (isStreamingRequest(details)) return {};

        for (const category of ['ads', 'trackers']) {
            if (!this.settings.value[category]) continue;
            const engine = this.engines[category];
            const result = await runBlocker(engine, details);
            if (result.cancel || result.redirectURL) {
                if (result.cancel) {
                    this.statistics.record(category);
                    this.onStatusChange(this.getStatus());
                }
                return result;
            }
        }
        return {};
    }

    onHeadersReceived(details) {
        if (!this.ready || !this.settings.value.enabled ||
            this.whitelist.has(getTopFrameUrl(details))) return {};
        return this.applyResponseFilters(details);
    }

    async applyResponseFilters(details) {
        let response = {};
        const currentDetails = { ...details };
        for (const engine of this.activeEngines()) {
            const result = await new Promise((resolve, reject) => {
                try {
                    engine.onHeadersReceived(currentDetails, resolve);
                } catch (error) {
                    reject(error);
                }
            });
            response = { ...response, ...result };
            if (result.responseHeaders) currentDetails.responseHeaders = result.responseHeaders;
        }
        return response;
    }

    isCosmeticsEnabled(url) {
        if (!this.ready || !this.settings.value.enabled || !this.settings.value.ads) return false;
        return !this.whitelist.has(url);
    }

    activeEngines() {
        if (!this.ready || !this.settings.value.enabled) return [];
        return ['ads', 'trackers']
            .filter(category => this.settings.value[category])
            .map(category => this.engines[category]);
    }

    async setOption(key, enabled) {
        if (!this.ready) throw new Error('Le moteur Adblock n’est pas prêt.');
        await this.settings.set(key, enabled);
        return this.getStatus();
    }

    async setWhitelisted(domain, allowed) {
        if (!this.ready) throw new Error('Le moteur Adblock n’est pas prêt.');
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
        if (isKnownAdRedirectUrl(url)) {
            this.statistics.record('popups');
            this.onStatusChange(this.getStatus());
            return true;
        }

        const details = { id: -1, url, resourceType: 'mainFrame', referrer: sourceUrl };
        const request = Request.fromRawDetails({
            requestId: 'warisat-popup',
            url,
            type: 'main_frame',
            sourceUrl,
            _originalRequestDetails: details
        });
        for (const category of ['ads', 'trackers']) {
            if (this.settings.value[category] && this.engines[category].match(request).match) {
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
            filters: this.filterLists.getStatus(),
            statistics: this.statistics.getSnapshot()
        };
    }

    dispose() {
        for (const remove of this.removeHandlers.splice(0)) remove();
        if (this.preloadScriptId !== null) {
            this.session.unregisterPreloadScript(this.preloadScriptId);
            this.preloadScriptId = null;
        }
        this.ipcMain.removeHandler(COSMETIC_FILTERS_CHANNEL);
        this.ipcMain.removeHandler(MUTATION_OBSERVER_CHANNEL);
        this.ready = false;
    }
}

module.exports = { AdblockManager, getTopFrameUrl, isStreamingRequest };
