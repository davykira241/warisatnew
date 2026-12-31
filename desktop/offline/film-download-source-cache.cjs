'use strict';

const { normalizeHttpUrl } = require('../security/url-validator.cjs');

const DEFAULT_MAX_ENTRIES = 120;
const DEFAULT_TTL_MS = 15 * 60 * 1000;

class FilmDownloadSourceCache {
    constructor({ maxEntries = DEFAULT_MAX_ENTRIES, ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
        if (!Number.isInteger(maxEntries) || maxEntries < 1) {
            throw new TypeError('maxEntries doit être un entier positif.');
        }
        if (!Number.isFinite(ttlMs) || ttlMs < 1000) {
            throw new TypeError('ttlMs doit être supérieur ou égal à 1000 ms.');
        }
        this.maxEntries = maxEntries;
        this.ttlMs = ttlMs;
        this.now = typeof now === 'function' ? now : Date.now;
        this.entries = new Map();
    }

    remember(stream) {
        if (!stream || typeof stream !== 'object') return false;
        const id = typeof stream.id === 'string' ? stream.id : '';
        if (!/^[a-f0-9-]{36}$/i.test(id)) return false;
        const url = normalizeHttpUrl(stream.url);
        if (!url) return false;

        const snapshot = {
            ...stream,
            id,
            url,
            headers: stream.headers && typeof stream.headers === 'object'
                ? { ...stream.headers }
                : {},
            responseHeaders: stream.responseHeaders && typeof stream.responseHeaders === 'object'
                ? { ...stream.responseHeaders }
                : {}
        };
        this.entries.delete(id);
        this.entries.set(id, {
            stream: snapshot,
            expiresAt: this.now() + this.ttlMs
        });
        this.prune();
        return true;
    }

    get(id) {
        if (typeof id !== 'string') return null;
        this.prune();
        const entry = this.entries.get(id);
        if (!entry) return null;
        // Refresh LRU order without extending the original expiry.
        this.entries.delete(id);
        this.entries.set(id, entry);
        return {
            ...entry.stream,
            headers: { ...entry.stream.headers },
            responseHeaders: { ...entry.stream.responseHeaders }
        };
    }

    prune() {
        const now = this.now();
        for (const [id, entry] of this.entries) {
            if (!entry || entry.expiresAt <= now) this.entries.delete(id);
        }
        while (this.entries.size > this.maxEntries) {
            this.entries.delete(this.entries.keys().next().value);
        }
    }

    clear() {
        this.entries.clear();
    }

    get size() {
        this.prune();
        return this.entries.size;
    }
}

module.exports = { FilmDownloadSourceCache, DEFAULT_MAX_ENTRIES, DEFAULT_TTL_MS };
