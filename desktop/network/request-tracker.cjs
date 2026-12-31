const { classifyMediaResource } = require('./stream-classifier.cjs');

const SAFE_REQUEST_HEADERS = new Set(['origin', 'referer', 'user-agent']);
const SAFE_RESPONSE_HEADERS = new Set([
    'content-disposition',
    'x-video-title',
    'x-movie-title',
    'x-content-title',
    'title'
]);

function selectSafeHeaders(headers = {}) {
    const safeHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
        if (SAFE_REQUEST_HEADERS.has(name.toLowerCase()) && typeof value === 'string' && !/[\r\n]/.test(value)) {
            safeHeaders[name.toLowerCase()] = value.slice(0, 2048);
        }
    }
    return safeHeaders;
}

function selectSafeResponseHeaders(headers = {}) {
    const safeHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
        const key = name.toLowerCase();
        if (!SAFE_RESPONSE_HEADERS.has(key)) continue;
        const normalized = Array.isArray(value) ? value[0] : value;
        if (typeof normalized === 'string' && !/[\r\n]/.test(normalized)) {
            safeHeaders[key] = normalized.slice(0, 1024);
        }
    }
    return safeHeaders;
}

class RequestTracker {
    constructor({ maxEntries = 2000 } = {}) {
        this.maxEntries = maxEntries;
        this.requests = new Map();
    }

    recordRequest(params, pageUrl = '', frameUrl = '') {
        if (!params?.requestId || !params.request?.url) return null;
        const requestKey = params.trackerKey || params.requestId;
        const request = params.request;
        const existing = this.requests.get(requestKey);
        const entry = {
            url: request.url,
            pageUrl,
            frameUrl,
            frameId: params.frameId || existing?.frameId || '',
            frameKey: params.frameKey || existing?.frameKey || '',
            resourceType: params.type || existing?.resourceType || '',
            mimeType: existing?.mimeType || '',
            responseHeaders: existing?.responseHeaders || {},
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
        entry.responseUrl = typeof params.response.url === 'string' ? params.response.url : (entry.responseUrl || entry.url);
        entry.responseHeaders = selectSafeResponseHeaders(params.response.headers);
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
            ? classifyMediaResource(entry.url, entry.mimeType, entry.resourceType, entry.responseHeaders)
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

module.exports = { RequestTracker, selectSafeHeaders, selectSafeResponseHeaders };
