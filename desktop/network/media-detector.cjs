const { randomUUID } = require('node:crypto');
const { isPlayableMedia } = require('./stream-classifier.cjs');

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
        const stream = {
            id: streamId,
            url: entry.url,
            pageUrl: entry.pageUrl,
            type: candidate.type,
            mimeType: entry.mimeType || '',
            resourceType: entry.resourceType || '',
            blockedReason: entry.blockedReason,
            headers: entry.headers || {}
        };
        this.streams.delete(streamId);
        this.streams.set(streamId, stream);
        this.streamIdsByUrl.set(entry.url, streamId);
        while (this.streams.size > this.maxStreams) {
            const [oldestId, oldest] = this.streams.entries().next().value;
            this.streams.delete(oldestId);
            this.streamIdsByUrl.delete(oldest.url);
        }

        this.onDetected({
            id: streamId,
            url: maskUrl(entry.url),
            pageOrigin: originOf(entry.pageUrl),
            type: candidate.type,
            mimeType: entry.mimeType || '',
            resourceType: entry.resourceType || '',
            blockedReason: entry.blockedReason
        });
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
