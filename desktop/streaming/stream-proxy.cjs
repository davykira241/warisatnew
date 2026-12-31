const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const crypto = require('node:crypto');
const { getAllowedStreamHeaders } = require('./stream-headers.cjs');

function isPrivateAddress(address) {
    if (typeof address !== 'string') return true;
    const mappedV4 = address.toLowerCase().match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mappedV4) return isPrivateAddress(mappedV4[1]);
    const mappedHex = address.toLowerCase().match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
        const high = Number.parseInt(mappedHex[1], 16);
        const low = Number.parseInt(mappedHex[2], 16);
        const ipv4 = [
            (high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255
        ].join('.');
        return isPrivateAddress(ipv4);
    }
    const compatibleV4 = address.toLowerCase().match(/^::(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (compatibleV4) return true;
    if (net.isIPv4(address)) {
        const parts = address.split('.').map(Number);
        return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
            (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
            (parts[0] === 169 && parts[1] === 254) ||
            (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
            (parts[0] === 192 && parts[1] === 168) ||
            (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) ||
            (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) ||
            parts[0] >= 224;
    }
    if (net.isIPv6(address)) {
        const normalized = address.toLowerCase();
        const firstSegment = normalized.split(':')[0] || '0';
        const first = Number.parseInt(firstSegment, 16);
        // Only accept IPv6 global-unicast allocations (2000::/3).
        return !Number.isFinite(first) || first < 0x2000 || first > 0x3fff;
    }
    return true;
}

function isHlsPlaylist(target, contentType = '') {
    return /mpegurl/i.test(String(contentType)) || /\.m3u8$/i.test(target.pathname);
}

function normalizeCookieJar(cookies) {
    if (!Array.isArray(cookies)) return [];
    return cookies.slice(0, 500).map(cookie => {
        if (!cookie || typeof cookie !== 'object') return null;
        const rawDomain = String(cookie.domain || '').toLowerCase();
        const includeSubdomains = rawDomain.startsWith('.');
        const domain = rawDomain.replace(/^\./, '');
        const name = String(cookie.name || '');
        const value = String(cookie.value || '');
        const cookiePath = typeof cookie.path === 'string' && cookie.path.startsWith('/')
            ? cookie.path.slice(0, 2048)
            : '/';
        if (!/^[a-z0-9.-]{1,253}$/.test(domain) ||
            !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/.test(name) ||
            /[;\r\n\0]/.test(value) || value.length > 4096) return null;
        return {
            domain,
            includeSubdomains,
            name,
            value,
            path: cookiePath,
            secure: cookie.secure === true,
            expirationDate: Number.isFinite(cookie.expirationDate) ? cookie.expirationDate : 0
        };
    }).filter(Boolean);
}

function cookieMatchesTarget(cookie, target, nowSeconds = Date.now() / 1000) {
    const host = target.hostname.toLowerCase();
    const domainMatches = host === cookie.domain ||
        (cookie.includeSubdomains === true && host.endsWith('.' + cookie.domain));
    if (!domainMatches) return false;
    if (cookie.secure && target.protocol !== 'https:') return false;
    if (cookie.expirationDate > 0 && cookie.expirationDate <= nowSeconds) return false;
    const requestPath = target.pathname || '/';
    const cookiePath = cookie.path || '/';
    if (!requestPath.startsWith(cookiePath)) return false;
    if (!cookiePath.endsWith('/') && requestPath.length > cookiePath.length &&
        requestPath[cookiePath.length] !== '/') return false;
    return true;
}

function getCookieHeaderForTarget(session, target) {
    if (Array.isArray(session?.cookieJar)) {
        return session.cookieJar
            .filter(cookie => cookieMatchesTarget(cookie, target))
            .sort((a, b) => b.path.length - a.path.length)
            .map(cookie => cookie.name + '=' + cookie.value)
            .join('; ');
    }
    // A legacy raw Cookie header is only safe on its original exact host.
    if (session?.legacyCookies && target.hostname.toLowerCase() === session.legacyCookieHost) {
        return session.legacyCookies;
    }
    return '';
}

function rewriteHlsManifest(content, baseUrl, createProxyUrl) {
    const rewrite = value => {
        try {
            const resolved = new URL(value.trim(), baseUrl);
            if (!['http:', 'https:'].includes(resolved.protocol)) return value;
            return createProxyUrl(resolved.href);
        } catch {
            return value;
        }
    };

    return String(content).split(/\r?\n/).map(line => {
        if (!line) return line;
        if (line.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_match, uri) => 'URI="' + rewrite(uri) + '"');
        }
        return rewrite(line);
    }).join('\n');
}

function corsHeaders() {
    return {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': 'Range, Accept, Content-Type',
        'access-control-expose-headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type, ETag, Last-Modified',
        'cross-origin-resource-policy': 'cross-origin'
    };
}

class StreamProxy {
    constructor({
        host = '127.0.0.1',
        port = 0,
        ttlMs = 15 * 60 * 1000,
        lookupHost = dns.promises.lookup,
        cookieResolver = null,
        cookieCacheTtlMs = 15000,
        onTransfer = () => {}
    } = {}) {
        this.host = host;
        this.port = port;
        this.ttlMs = ttlMs;
        this.lookupHost = lookupHost;
        this.cookieResolver = typeof cookieResolver === 'function' ? cookieResolver : null;
        this.cookieCacheTtlMs = cookieCacheTtlMs;
        this.onTransfer = typeof onTransfer === 'function' ? onTransfer : () => {};
        this.cookieCache = new Map();
        this.sessions = new Map();
        this.server = http.createServer((request, response) => this.handle(request, response));
    }

    cleanupExpiredSessions() {
        const now = Date.now();
        for (const [token, session] of this.sessions.entries()) {
            if (!session || session.expiresAt < now) this.sessions.delete(token);
        }
    }

    createSession({ url, headers = {}, cookies = [], ttlMs, transferId = null } = {}) {
        if (typeof url !== 'string') throw new Error('URL cible absente de la session proxy.');
        const target = new URL(url);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
            throw new Error('URL cible refusée par le proxy.');
        }
        this.cleanupExpiredSessions();
        const token = crypto.randomBytes(32).toString('base64url');
        const cleanHeaders = getAllowedStreamHeaders(headers);
        const cookieJar = normalizeCookieJar(cookies);
        const legacyCookies = typeof cookies === 'string' && !/[\r\n]/.test(cookies)
            ? cookies.slice(0, 8192)
            : '';
        const sessionTtlMs = Number.isFinite(ttlMs)
            ? Math.max(1000, Math.min(ttlMs, 24 * 60 * 60 * 1000))
            : this.ttlMs;
        const session = {
            token,
            ttlMs: sessionTtlMs,
            url: target.href,
            initialHost: target.hostname.toLowerCase(),
            headers: cleanHeaders,
            cookieJar,
            legacyCookies,
            legacyCookieHost: target.hostname.toLowerCase(),
            transferId: typeof transferId === 'string' && /^[a-f0-9-]{36}$/i.test(transferId) ? transferId : null,
            expiresAt: Date.now() + sessionTtlMs
        };
        this.sessions.set(token, session);
        return session;
    }

    getLocalStreamUrl(token) {
        return 'http://' + this.host + ':' + this.port + '/s/' + token;
    }

    createStreamUrl({ url, headers = {}, cookies = '', ttlMs, transferId = null } = {}) {
        if (!this.port) return url;
        const session = this.createSession({ url, headers, cookies, ttlMs, transferId });
        return this.getLocalStreamUrl(session.token);
    }

    createNestedStreamUrl(parentSession, url) {
        const session = this.createSession({
            url,
            headers: parentSession?.headers || {},
            cookies: parentSession?.cookieJar || parentSession?.legacyCookies || '',
            ttlMs: parentSession?.ttlMs,
            transferId: parentSession?.transferId || null
        });
        return this.getLocalStreamUrl(session.token);
    }

    async start() {
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.port, this.host, resolve);
        });
        this.port = this.server.address().port;
        return 'http://' + this.host + ':' + this.port;
    }

    close() {
        this.sessions.clear();
        this.cookieCache.clear();
        return new Promise(resolve => {
            if (!this.server.listening) return resolve();
            this.server.close(resolve);
        });
    }

    async handle(request, response) {
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method || '')) {
            response.writeHead(405, corsHeaders()).end();
            return;
        }
        const localUrl = new URL(request.url, 'http://' + this.host + ':' + this.port);
        const parts = localUrl.pathname.split('/').filter(Boolean);
        if (parts[0] !== 's' || !parts[1]) {
            response.writeHead(404, corsHeaders()).end();
            return;
        }
        const session = this.sessions.get(parts[1]);
        if (!session || session.expiresAt < Date.now()) {
            if (session) this.sessions.delete(parts[1]);
            response.writeHead(403, corsHeaders()).end();
            return;
        }
        if (request.method === 'OPTIONS') {
            response.writeHead(204, corsHeaders()).end();
            return;
        }
        try {
            await this.proxyFetch(session.url, request, response, session);
        } catch (_error) {
            if (!response.headersSent) response.writeHead(502, corsHeaders()).end('Flux inaccessible');
            else response.destroy();
        }
    }

    async resolvePublicHost(hostname) {
        const normalized = String(hostname).replace(/^\[|\]$/g, '');
        if (net.isIP(normalized)) {
            if (isPrivateAddress(normalized)) throw new Error('Adresse réseau privée refusée');
            return { address: normalized, family: net.isIP(normalized) };
        }
        const addresses = await this.lookupHost(normalized, { all: true, verbatim: true });
        if (!Array.isArray(addresses) || !addresses.length ||
            addresses.some(entry => !entry || isPrivateAddress(entry.address))) {
            throw new Error('Adresse réseau privée ou non résolue refusée');
        }
        return addresses[0];
    }

    async resolveCookieHeader(session, target) {
        if (this.cookieResolver) {
            const cacheKey = target.origin.toLowerCase() + target.pathname;
            const cached = this.cookieCache.get(cacheKey);
            let cookieJar = cached && cached.expiresAt > Date.now() ? cached.cookies : null;
            if (!cookieJar) {
                try {
                    const result = await this.cookieResolver(target.href);
                    cookieJar = normalizeCookieJar(result);
                    this.cookieCache.set(cacheKey, {
                        cookies: cookieJar,
                        expiresAt: Date.now() + this.cookieCacheTtlMs
                    });
                    while (this.cookieCache.size > 100) {
                        this.cookieCache.delete(this.cookieCache.keys().next().value);
                    }
                } catch {
                    cookieJar = null;
                }
            }
            if (cookieJar) {
                const resolvedHeader = getCookieHeaderForTarget({ cookieJar }, target);
                if (resolvedHeader) return resolvedHeader;
            }
        }
        return getCookieHeaderForTarget(session, target);
    }

    createPinnedLookup(resolved) {
        return (_hostname, options, callback) => {
            if (options?.all) {
                callback(null, [{ address: resolved.address, family: resolved.family }]);
            } else {
                callback(null, resolved.address, resolved.family);
            }
        };
    }

    async proxyFetch(targetValue, request, response, session = null, redirects = 0) {
        if (redirects > 5) throw new Error('Nombre maximal de redirections dépassé');
        let target;
        try {
            target = new URL(targetValue);
        } catch {
            throw new Error('URL cible invalide');
        }
        if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Protocole refusé');
        const resolved = await this.resolvePublicHost(target.hostname);

        const headers = {};
        if (session?.headers) {
            for (const [key, value] of Object.entries(session.headers)) {
                if (!['host', 'connection', 'content-length'].includes(key)) headers[key] = value;
            }
        }
        if (request.headers.range) headers.range = request.headers.range;
        if (!headers['user-agent'] && request.headers['user-agent']) headers['user-agent'] = request.headers['user-agent'];
        const cookieHeader = await this.resolveCookieHeader(session, target);
        if (cookieHeader) headers.cookie = cookieHeader;

        const transport = target.protocol === 'https:' ? https : http;
        const upstream = transport.request(target, {
            method: request.method,
            headers,
            timeout: 15000,
            lookup: this.createPinnedLookup(resolved)
        }, upstreamResponse => {
            if ([301, 302, 303, 307, 308].includes(upstreamResponse.statusCode) && upstreamResponse.headers.location) {
                upstreamResponse.resume();
                void this.proxyFetch(
                    new URL(upstreamResponse.headers.location, target).href,
                    request,
                    response,
                    session,
                    redirects + 1
                );
                return;
            }

            const status = upstreamResponse.statusCode || 502;
            if (session?.transferId && status >= 200 && status < 300) {
                upstreamResponse.on('data', chunk => {
                    try { this.onTransfer({ transferId: session.transferId, bytes: chunk.length }); } catch {}
                });
            }
            const passthrough = corsHeaders();
            for (const name of ['content-type', 'content-length', 'accept-ranges', 'content-range', 'etag', 'last-modified']) {
                if (upstreamResponse.headers[name] !== undefined) passthrough[name] = upstreamResponse.headers[name];
            }

            if (
                request.method === 'GET' &&
                status >= 200 && status < 300 &&
                isHlsPlaylist(target, upstreamResponse.headers['content-type']) &&
                !request.headers.range
            ) {
                const chunks = [];
                upstreamResponse.on('data', chunk => chunks.push(Buffer.from(chunk)));
                upstreamResponse.on('end', () => {
                    const source = Buffer.concat(chunks).toString('utf8');
                    const rewritten = rewriteHlsManifest(source, target.href, childUrl =>
                        this.createNestedStreamUrl(session, childUrl)
                    );
                    const body = Buffer.from(rewritten, 'utf8');
                    delete passthrough['content-length'];
                    delete passthrough['content-range'];
                    passthrough['content-length'] = String(body.length);
                    response.writeHead(status, passthrough);
                    response.end(body);
                });
                upstreamResponse.on('error', error => response.destroy(error));
                return;
            }

            response.writeHead(status, passthrough);
            if (request.method === 'HEAD') {
                upstreamResponse.resume();
                response.end();
            } else {
                upstreamResponse.pipe(response);
            }
        });
        upstream.on('timeout', () => upstream.destroy(new Error('Timeout upstream')));
        upstream.on('error', error => {
            if (!response.headersSent) response.writeHead(502, corsHeaders()).end();
            else response.destroy(error);
        });
        upstream.end();
    }
}

module.exports = {
    StreamProxy,
    isPrivateAddress,
    isHlsPlaylist,
    rewriteHlsManifest,
    corsHeaders,
    normalizeCookieJar,
    cookieMatchesTarget,
    getCookieHeaderForTarget
};
