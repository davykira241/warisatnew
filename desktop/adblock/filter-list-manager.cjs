const fs = require('node:fs/promises');
const path = require('node:path');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

const UASSETS = 'https://ublockorigin.github.io/uAssets/filters/';

const FILTER_LISTS = Object.freeze({
    ads: Object.freeze([
        'https://easylist.to/easylist/easylist.txt',
        UASSETS + 'filters.txt',
        UASSETS + 'unbreak.txt',
        UASSETS + 'badware.txt',
        UASSETS + 'resource-abuse.txt',
        UASSETS + 'annoyances.txt',
        // uAssets uses an include directive in annoyances.txt. Fetch the included
        // rules directly as Ghostery's list loader does not expand remote includes.
        'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-others.txt'
    ]),
    trackers: Object.freeze([
        'https://easylist.to/easylist/easyprivacy.txt',
        UASSETS + 'privacy.txt'
    ])
});

class FilterListManager {
    constructor({ cacheDirectory, fetchImpl = globalThis.fetch, blockerClass = ElectronBlocker, onWarning = console.warn }) {
        if (typeof fetchImpl !== 'function') throw new Error('Fetch est requis pour charger les listes Adblock.');
        this.cacheDirectory = cacheDirectory;
        this.fetchImpl = fetchImpl;
        this.blockerClass = blockerClass;
        this.onWarning = onWarning;
        this.engines = null;
        this.updatedAt = null;
    }

    async load({ refresh = false } = {}) {
        const engines = {};
        const timestamps = [];
        for (const [name, urls] of Object.entries(FILTER_LISTS)) {
            const loaded = await this.loadEngine(name, urls, refresh);
            engines[name] = loaded.engine;
            timestamps.push(loaded.updatedAt);
        }
        this.engines = engines;
        this.updatedAt = new Date(Math.min(...timestamps.map(value => value.getTime()))).toISOString();
        return engines;
    }

    async loadEngine(name, urls, refresh) {
        const cachePath = path.join(this.cacheDirectory, `${name}.bin`);
        let cachedEngine = null;
        let cachedAt = null;
        let cacheError = null;
        try {
            cachedEngine = this.blockerClass.deserialize(await fs.readFile(cachePath));
            cachedAt = (await fs.stat(cachePath)).mtime;
            if (!refresh) return { engine: cachedEngine, updatedAt: cachedAt };
        } catch (error) {
            if (error.code !== 'ENOENT') {
                cacheError = error;
                this.onWarning(`Cache Adblock « ${name} » illisible; actualisation demandée.`);
            }
        }

        try {
            const engine = await this.blockerClass.fromLists(
                this.fetchImpl,
                urls,
                { loadCosmeticFilters: true, loadNetworkFilters: true }
            );
            await this.writeCache(cachePath, engine.serialize());
            return { engine, updatedAt: new Date() };
        } catch (error) {
            if (cachedEngine) {
                this.onWarning(`Actualisation Adblock « ${name} » impossible; cache hors ligne conservé.`);
                return { engine: cachedEngine, updatedAt: cachedAt };
            }
            if (cacheError) {
                throw new AggregateError(
                    [error, cacheError],
                    `Impossible de charger la liste Adblock « ${name} » ou de lire son cache.`
                );
            }
            throw new Error(`Impossible de charger la liste Adblock « ${name} »: ${error.message}`, { cause: error });
        }
    }

    async writeCache(cachePath, contents) {
        await fs.mkdir(this.cacheDirectory, { recursive: true });
        const temporaryPath = `${cachePath}.tmp-${process.pid}`;
        try {
            await fs.writeFile(temporaryPath, contents, { mode: 0o600 });
            await fs.rename(temporaryPath, cachePath);
        } catch (error) {
            await fs.rm(temporaryPath, { force: true });
            throw error;
        }
    }

    getStatus() {
        return { updatedAt: this.updatedAt, ready: Boolean(this.engines) };
    }
}

module.exports = { FilterListManager, FILTER_LISTS };
