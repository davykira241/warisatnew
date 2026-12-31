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

    async getScopedCookies(url) {
        if (!this.electronSession) return [];
        try {
            return await getCookiesForStream(this.electronSession, url);
        } catch (error) {
            throw new Error('Les informations de session nécessaires au flux sont indisponibles.', { cause: error });
        }
    }

    async prepareBrowserPlayback(value, options = {}) {
        const url = validatePlaybackRequest(value);
        const parsed = new URL(url);
        const cookies = await this.getScopedCookies(url);
        const headers = extractStreamHeaders(options) || {};
        const isHls = /\.m3u8$/i.test(parsed.pathname) ||
            /mpegurl/i.test(String(options.mimeType || ''));
        const isInsecureHttp = parsed.protocol === 'http:';
        const hasCustomHeaders = Object.keys(headers).length > 0;
        const mustProxy = options.forceProxy === true || isHls || isInsecureHttp || hasCustomHeaders;

        if (!mustProxy) return { url, proxied: false };
        if (!this.streamProxy || typeof this.streamProxy.createStreamUrl !== 'function' || !this.streamProxy.port) {
            throw new Error('Le proxy média local est indisponible pour ce flux navigateur.');
        }

        const proxyInput = { url, headers, cookies };
        if (Number.isFinite(options.sessionTtlMs)) proxyInput.ttlMs = options.sessionTtlMs;
        if (typeof options.transferId === 'string' && /^[a-f0-9-]{36}$/i.test(options.transferId)) {
            proxyInput.transferId = options.transferId;
        }
        const proxiedUrl = this.streamProxy.createStreamUrl(proxyInput);
        if (typeof proxiedUrl !== 'string' || !proxiedUrl.startsWith('http://127.0.0.1:')) {
            throw new Error('Le proxy média n’a pas fourni une URL locale valide.');
        }
        return { url: proxiedUrl, proxied: true };
    }

    async resolveProxyUrlIfNeeded(url, headers, cookies) {
        if (!this.streamProxy || typeof this.streamProxy.createStreamUrl !== 'function') {
            return url;
        }
        try {
            const parsed = new URL(url);
            const isInsecureHttp = parsed.protocol === 'http:';
            const isHls = /\.m3u8$/i.test(parsed.pathname);
            const hasCustomHeaders = Boolean(headers && Object.keys(headers).length > 0);
            if (!isInsecureHttp && !isHls && !hasCustomHeaders) {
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