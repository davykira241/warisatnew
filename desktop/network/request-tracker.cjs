const { classifyMediaResource } = require('./stream-classifier.cjs');

const SAFE_REQUEST_HEADERS = new Set(['origin', 'referer', 'user-agent']);

function selectSafeHeaders(headers = {}) {
    const safeHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
        if (SAFE_REQUEST_HEADERS.has(name.toLowerCase()) && typeof value === 'string' && !/[\r\n]/.test(value)) {
            safeHeaders[name.toLowerCase()] = value;
        }
    }
    return safeHeaders;
}

class RequestTracker {
    constructor({ maxEntries = 2000 } = {}) {
        this.maxEntries = maxEntries;
        this.requests = new Map();
    }

    recordRequest(params, pageUrl = '') {
        if (!params?.requestId || !params.request?.url) return null;
        const requestKey = params.trackerKey || params.requestId;
        const request = params.request;
        const existing = this.requests.get(requestKey);
        const entry = {
            url: request.url,
            pageUrl,
            frameId: params.frameId || existing?.frameId || '',
            resourceType: params.type || existing?.resourceType || '',
            mimeType: existing?.mimeType || '',
            blockedReason: existing?.blockedReason || '',
            headers: selectSafeHeaders(request.headers),
            timestamp: Date.now()
        };
        this.requests.delete(requestKey);
        this.requests.set(requestKey, entry);
        this.trim();
        return entry;
    }

    recordResponse(params) {
        const entry = this.requests.get(params?.trackerKey || params?.requestId);
        if (!entry || !params.response) return null;
        entry.mimeType = params.response.mimeType || entry.mimeType;
        entry.status = params.response.status;
        entry.blockedReason = params.response.blockedReason || entry.blockedReason;
        return entry;
    }

    markLoadingFailed(params) {
        const entry = this.requests.get(params?.trackerKey || params?.requestId);
        if (!entry) return null;
        entry.blockedReason = params.blockedReason || 'network-error';
        return entry;
    }

    classify(entry) {
        return entry
            ? classifyMediaResource(entry.url, entry.mimeType, entry.resourceType)
            : null;
    }

    trim() {
        while (this.requests.size > this.maxEntries) {
            this.requests.delete(this.requests.keys().next().value);
        }
    }

    clear() {
        this.requests.clear();
    }
}

module.exports = { RequestTracker, selectSafeHeaders };
