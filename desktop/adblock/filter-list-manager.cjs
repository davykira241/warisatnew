'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { FilterSet, Engine } = require('adblock-rs');

const UASSETS = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/';
const BRAVE_LISTS = 'https://raw.githubusercontent.com/brave/adblock-lists/master/';
const BRAVE_RESOURCES_URL = 'https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json';

const FILTER_LISTS = Object.freeze({
    ads: Object.freeze([
        UASSETS + 'filters.txt',
        UASSETS + 'filters-2020.txt',
        UASSETS + 'filters-2021.txt',
        UASSETS + 'filters-2022.txt',
        UASSETS + 'filters-2023.txt',
        UASSETS + 'filters-2024.txt',
        UASSETS + 'filters-2025.txt',
        UASSETS + 'filters-2026.txt',
        UASSETS + 'filters-general.txt',
        UASSETS + 'badware.txt',
        UASSETS + 'resource-abuse.txt',
        UASSETS + 'unbreak.txt',
        UASSETS + 'quick-fixes.txt',
        UASSETS + 'ubo-link-shorteners.txt',
        'https://easylist.to/easylist/easylist.txt',
        'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-agh-online.txt',
        BRAVE_LISTS + 'brave-unbreak.txt',
        BRAVE_LISTS + 'brave-lists/brave-specific.txt',
        BRAVE_LISTS + 'brave-lists/brave-social.txt',
        BRAVE_LISTS + 'brave-lists/brave-unbreak.txt',
        BRAVE_LISTS + 'brave-lists/brave-firstparty.txt',
        BRAVE_LISTS + 'brave-lists/brave-firstparty-regional.txt',
        BRAVE_LISTS + 'brave-lists/brave-sugarcoat.txt',
        'https://secure.fanboy.co.nz/fanboy-cookiemonster_ubo.txt',
        UASSETS + 'annoyances-cookies.txt',
        BRAVE_LISTS + 'brave-lists/brave-cookie-specific.txt',
        BRAVE_LISTS + 'brave-lists/brave-cookie-notice-blocker-exceptions.txt',
        'https://secure.fanboy.co.nz/fanboy-mobile-notifications.txt',
        'https://filters.adtidy.org/extension/ublock/filters/16.txt'
    ]),
    trackers: Object.freeze([
        'https://easylist.to/easylist/easyprivacy.txt',
        UASSETS + 'privacy.txt'
    ])
});

function toArrayBuffer(buffer) {
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

class FilterListManager {
    constructor({
        cacheDirectory,
        fetchImpl = globalThis.fetch,
        onWarning = console.warn,
        engineFactory = filterSet => new Engine(filterSet),
        filterSetFactory = debug => new FilterSet(debug)
    }) {
        if (typeof fetchImpl !== 'function') {
            throw new Error('Fetch est requis pour charger les listes Brave.');
        }
        this.cacheDirectory = cacheDirectory;
        this.fetchImpl = fetchImpl;
        this.onWarning = onWarning;
        this.engineFactory = engineFactory;
        this.filterSetFactory = filterSetFactory;
        this.engines = null;
        this.updatedAt = null;
        this.resourcesCount = 0;
        this.loadedLists = { ads: 0, trackers: 0 };
    }

    async load({ refresh = false } = {}) {
        this.updatedAt = null;
        await fs.mkdir(this.cacheDirectory, { recursive: true });
        const resources = await this.loadResources(refresh);
        const engines = {};

        for (const [name, urls] of Object.entries(FILTER_LISTS)) {
            const loaded = await this.loadEngine(name, urls, resources, refresh);
            engines[name] = loaded.engine;
            this.loadedLists[name] = loaded.loadedLists;
            if (loaded.updatedAt) {
                const date = loaded.updatedAt instanceof Date ? loaded.updatedAt : new Date(loaded.updatedAt);
                this.updatedAt = this.updatedAt
                    ? new Date(Math.min(new Date(this.updatedAt).getTime(), date.getTime())).toISOString()
                    : date.toISOString();
            }
        }

        this.engines = engines;
        this.resourcesCount = resources.length;
        return engines;
    }

    async loadResources(refresh) {
        const cachePath = path.join(this.cacheDirectory, 'brave-resources.json');
        let cachedResources = null;
        try {
            const parsed = JSON.parse(await fs.readFile(cachePath, 'utf8'));
            if (Array.isArray(parsed)) cachedResources = parsed;
        } catch (error) {
            if (error.code !== 'ENOENT') {
                this.onWarning('Le cache des ressources Brave est illisible ; téléchargement demandé.');
            }
        }

        if (cachedResources && !refresh) return cachedResources;

        try {
            const response = await this.fetchImpl(BRAVE_RESOURCES_URL);
            if (!response || !response.ok) {
                throw new Error('HTTP ' + (response?.status ?? 'inconnu'));
            }
            const resources = await response.json();
            if (!Array.isArray(resources)) {
                throw new Error('Le catalogue de ressources Brave a un format inattendu.');
            }
            await this.writeCache(cachePath, JSON.stringify(resources));
            return resources;
        } catch (error) {
            if (cachedResources) {
                this.onWarning('Actualisation des ressources Brave impossible ; cache existant conservé.');
                return cachedResources;
            }
            this.onWarning('Ressources de remplacement Brave indisponibles : ' + error.message);
            return [];
        }
    }

    async fetchList(url) {
        const response = await this.fetchImpl(url);
        if (!response || !response.ok) {
            throw new Error('HTTP ' + (response?.status ?? 'inconnu') + ' pour ' + url);
        }
        const contents = await response.text();
        if (typeof contents !== 'string' || contents.trim().length < 5) {
            throw new Error('La liste est vide ou invalide : ' + url);
        }
        return contents;
    }

    async buildEngine(name, urls, resources) {
        const filterSet = this.filterSetFactory(true);
        const loadedUrls = [];
        const failedUrls = [];

        // Limiter le nombre de téléchargements simultanés pour rester fiable sur
        // les connexions moins rapides et éviter de saturer le serveur de listes.
        for (let offset = 0; offset < urls.length; offset += 4) {
            const group = urls.slice(offset, offset + 4);
            const results = await Promise.all(group.map(async url => {
                try {
                    return { url, contents: await this.fetchList(url) };
                } catch (error) {
                    return { url, error };
                }
            }));

            for (const result of results) {
                if (result.error) {
                    failedUrls.push(result.url);
                    continue;
                }
                filterSet.addFilters(result.contents);
                loadedUrls.push(result.url);
            }
        }

        if (failedUrls.length > 0) {
            this.onWarning(failedUrls.length + ' liste(s) Brave indisponible(s) pour « ' + name + ' » ; les listes accessibles restent actives.');
        }

        const requiredLists = name === 'ads'
            ? [UASSETS + 'filters.txt', 'https://easylist.to/easylist/easylist.txt']
            : ['https://easylist.to/easylist/easyprivacy.txt', UASSETS + 'privacy.txt'];
        if (!requiredLists.some(url => loadedUrls.includes(url))) {
            throw new Error('Aucune liste principale de protection n’a pu être chargée pour « ' + name + ' ».');
        }

        const engine = this.engineFactory(filterSet);
        engine.useResources(resources);
        return { engine, loadedLists: loadedUrls.length, failedLists: failedUrls.length };
    }

    async loadEngine(name, urls, resources, refresh) {
        // Cache séparé de celui de Ghostery : les formats binaires des deux moteurs
        // ne sont pas interchangeables.
        const cachePath = path.join(this.cacheDirectory, 'brave-' + name + '.bin');
        let cachedEngine = null;
        let cachedAt = null;

        try {
            const buffer = await fs.readFile(cachePath);
            cachedEngine = this.engineFactory(this.filterSetFactory(true));
            cachedEngine.deserialize(toArrayBuffer(buffer));
            cachedEngine.useResources(resources);
            cachedAt = (await fs.stat(cachePath)).mtime;
            if (!refresh) {
                return { engine: cachedEngine, updatedAt: cachedAt, loadedLists: urls.length };
            }
        } catch (error) {
            if (error.code !== 'ENOENT') {
                this.onWarning('Cache Brave « ' + name + ' » illisible ; reconstruction demandée.');
                cachedEngine = null;
            }
        }

        try {
            const built = await this.buildEngine(name, urls, resources);
            const serialized = Buffer.from(new Uint8Array(built.engine.serialize()));
            await this.writeCache(cachePath, serialized);
            return {
                engine: built.engine,
                updatedAt: new Date(),
                loadedLists: built.loadedLists
            };
        } catch (error) {
            if (cachedEngine) {
                this.onWarning('Actualisation Brave « ' + name + ' » impossible ; cache existant conservé.');
                return { engine: cachedEngine, updatedAt: cachedAt, loadedLists: urls.length };
            }
            throw new Error('Impossible de construire le moteur Brave « ' + name + ' » : ' + error.message, { cause: error });
        }
    }

    async writeCache(cachePath, contents) {
        await fs.mkdir(path.dirname(cachePath), { recursive: true });
        const temporaryPath = cachePath + '.tmp-' + process.pid;
        try {
            await fs.writeFile(temporaryPath, contents, { mode: 0o600 });
            await fs.rename(temporaryPath, cachePath);
        } catch (error) {
            await fs.rm(temporaryPath, { force: true });
            throw error;
        }
    }

    getStatus() {
        return {
            engine: 'Brave adblock-rust',
            updatedAt: this.updatedAt,
            ready: Boolean(this.engines),
            loadedLists: { ...this.loadedLists },
            configuredLists: {
                ads: FILTER_LISTS.ads.length,
                trackers: FILTER_LISTS.trackers.length
            },
            resourcesCount: this.resourcesCount
        };
    }
}

module.exports = {
    FilterListManager,
    FILTER_LISTS,
    BRAVE_RESOURCES_URL,
    toArrayBuffer
};
