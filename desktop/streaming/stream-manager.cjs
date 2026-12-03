const { validatePlaybackRequest } = require('../security/ipc-security.cjs');
const { getCookiesForStream } = require('./cookie-manager.cjs');
const { classifyMediaResource } = require('./stream-classifier.cjs');

function extractStreamHeaders(stream) {
    if (!stream || typeof stream !== 'object') return undefined;
    const rawHeaders = stream.headers || stream.requestHeaders;
    if (!rawHeaders || typeof rawHeaders !== 'object') return undefined;

    const cleanHeaders = {};
    for (const [key, value] of Object.entries(rawHeaders)) {
        if (typeof key === 'string' && key.trim() && value !== undefined && value !== null) {
            cleanHeaders[key.trim()] = String(value);
        }
    }
    return Object.keys(cleanHeaders).length > 0 ? cleanHeaders : undefined;
}

class StreamManager {
    constructor({ mpvManager, electronSession, streamProxy = null }) {
        this.mpvManager = mpvManager;
        this.electronSession = electronSession;
        this.streamProxy = streamProxy;
    }

    classify(url, mimeType = '', resourceType = '') {
        return classifyMediaResource(url, mimeType, resourceType);
    }

    async resolveProxyUrlIfNeeded(url, headers, cookies) {
        if (!this.streamProxy || typeof this.streamProxy.createStreamUrl !== 'function') {
            return url;
        }
        try {
            const parsed = new URL(url);
            const isInsecureHttp = parsed.protocol === 'http:';
            const hasCustomHeaders = Boolean(headers && Object.keys(headers).length > 0);
            if (!isInsecureHttp && !hasCustomHeaders) {
                return url;
            }
            const proxied = await this.streamProxy.createStreamUrl({
                url,
                headers,
                cookies
            });
            return typeof proxied === 'string' && proxied ? proxied : url;
        } catch {
            return url;
        }
    }

    async playManual(value, options = {}) {
        const url = validatePlaybackRequest(value);
        let cookies = options.cookies;
        if (!cookies && this.electronSession) {
            try {
                cookies = await getCookiesForStream(this.electronSession, url);
            } catch {
                cookies = undefined;
            }
        }
        const headers = extractStreamHeaders(options);
        const playbackUrl = options.useProxy
            ? await this.resolveProxyUrlIfNeeded(url, headers, cookies)
            : url;

        return this.mpvManager.play({
            url: playbackUrl,
            headers,
            cookies
        });
    }

    async playDetected(stream, options = {}) {
        if (!stream || typeof stream.url !== 'string') {
            throw new Error('Le flux vidéo n’est plus disponible.');
        }
        const url = validatePlaybackRequest(stream.url);
        let cookies;
        try {
            cookies = await getCookiesForStream(this.electronSession, url);
        } catch (error) {
            throw new Error('Les informations de session nécessaires au flux sont indisponibles.', { cause: error });
        }
        const headers = extractStreamHeaders(stream);
        const playbackUrl = options.useProxy
            ? await this.resolveProxyUrlIfNeeded(url, headers, cookies)
            : url;

        return this.mpvManager.play({
            url: playbackUrl,
            headers,
            cookies
        });
    }
}

module.exports = { StreamManager };