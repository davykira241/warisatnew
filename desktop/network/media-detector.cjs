const { randomUUID } = require('node:crypto');
const { isPlayableMedia } = require('./stream-classifier.cjs');
const { suggestMediaTitle } = require('../film-download-assistant.cjs');

function maskUrl(value) {
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.href;
    } catch {
        return '';
    }
}

class MediaDetector {
    constructor({ onDetected, maxStreams = 100 } = {}) {
        this.onDetected = onDetected || (() => {});
        this.maxStreams = maxStreams;
        this.streams = new Map();
        this.streamIdsByUrl = new Map();
    }

    consider(entry, candidate) {
        return this.offer(entry, candidate, { requireBlocked: true });
    }

    offer(entry, candidate, { requireBlocked = false } = {}) {
        if (!entry || !candidate || !isPlayableMedia(candidate) || (requireBlocked && !entry.blockedReason)) return null;
        const streamId = this.streamIdsByUrl.get(entry.url) || randomUUID();
        const previous = this.streams.get(streamId);
        const now = Date.now();
        const shouldNotify = !previous ||
            previous.pageUrl !== entry.pageUrl ||
            now - Number(previous.lastNotifiedAt || 0) >= 15000;
        const stream = {
            id: streamId,
            url: entry.url,
            pageUrl: entry.pageUrl,
            frameId: entry.frameId || '',
            frameKey: entry.frameKey || '',
            status: Number(entry.status || 0),
            timestamp: Number(entry.timestamp || now),
            responseUrl: entry.responseUrl || entry.url,
            frameUrl: entry.frameUrl || '',
            pageTitle: entry.pageTitle || '',
            responseHeaders: entry.responseHeaders || {},
            type: candidate.type,
            mimeType: entry.mimeType || '',
            resourceType: entry.resourceType || '',
            blockedReason: entry.blockedReason,
            headers: entry.headers || {},
            lastNotifiedAt: shouldNotify ? now : (previous?.lastNotifiedAt || now)
        };
        this.streams.delete(streamId);
        this.streams.set(streamId, stream);
        this.streamIdsByUrl.set(entry.url, streamId);
        while (this.streams.size > this.maxStreams) {
            const [oldestId, oldest] = this.streams.entries().next().value;
            this.streams.delete(oldestId);
            this.streamIdsByUrl.delete(oldest.url);
        }

        if (shouldNotify) {
            this.onDetected({
                id: streamId,
                url: maskUrl(entry.url),
                title: suggestMediaTitle(entry.responseUrl || entry.url, entry.frameUrl || entry.pageUrl, entry.responseHeaders, entry.pageTitle),
                pageOrigin: originOf(entry.frameUrl || entry.pageUrl),
                type: candidate.type,
                mimeType: entry.mimeType || '',
                resourceType: entry.resourceType || '',
                blockedReason: entry.blockedReason
            });
        }
        return streamId;
    }

    get(streamId) {
        return this.streams.get(streamId) || null;
    }

    clear() {
        this.streams.clear();
        this.streamIdsByUrl.clear();
    }
}

function originOf(value) {
    try {
        return new URL(value).origin;
    } catch {
        return '';
    }
}

module.exports = { MediaDetector, maskUrl, originOf };
