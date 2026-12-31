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

    getRelatedCandidates(id, { limit = 12, windowMs = 5 * 60 * 1000 } = {}) {
        if (typeof id !== 'string' || !Number.isInteger(limit) || limit < 1 ||
            !Number.isFinite(windowMs) || windowMs < 0) return [];
        this.prune();
        const reference = this.entries.get(id)?.stream;
        if (!reference) return [];

        const contextKey = stream => [
            String(stream?.frameKey || stream?.frameId || stream?.frameUrl || ''),
            String(stream?.pageUrl || '')
        ].join('|');
        const referenceKey = contextKey(reference);
        const referenceTime = Number(reference.timestamp || reference.lastNotifiedAt || this.now());
        const matches = [];

        for (const [candidateId, entry] of this.entries) {
            const candidate = entry?.stream;
            if (!candidate || contextKey(candidate) !== referenceKey) continue;
            const candidateTime = Number(candidate.timestamp || candidate.lastNotifiedAt || referenceTime);
            if (candidateId !== id && Math.abs(referenceTime - candidateTime) > windowMs) continue;
            matches.push({ id: candidateId, timestamp: candidateTime, stream: candidate });
        }

        matches.sort((left, right) => right.timestamp - left.timestamp);
        const selected = matches.slice(0, limit);
        if (!selected.some(item => item.id === id)) {
            selected.push({ id, timestamp: referenceTime, stream: reference });
        }
        return selected.slice(0, limit).map(item => ({
            ...item.stream,
            headers: { ...(item.stream.headers || {}) },
            responseHeaders: { ...(item.stream.responseHeaders || {}) }
        }));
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
