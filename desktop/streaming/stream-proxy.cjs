const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const crypto = require('node:crypto');
const { getAllowedStreamHeaders } = require('./stream-headers.cjs');

function isPrivateAddress(address) {
    if (net.isIPv4(address)) {
        const parts = address.split('.').map(Number);
        return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 ||
            (parts[0] === 169 && parts[1] === 254) ||
            (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
            (parts[0] === 192 && parts[1] === 168) ||
            parts[0] >= 224;
    }
    if (net.isIPv6(address)) {
        const normalized = address.toLowerCase();
        return normalized === '::' || normalized === '::1' ||
            normalized.startsWith('fc') || normalized.startsWith('fd') ||
            normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
            normalized.startsWith('fea') || normalized.startsWith('feb') ||
            normalized.startsWith('ff');
    }
    return true;
}

function isHlsPlaylist(target, contentType = '') {
    return /mpegurl/i.test(String(contentType)) || /\.m3u8$/i.test(target.pathname);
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
    constructor({ host = '127.0.0.1', port = 0, ttlMs = 15 * 60 * 1000, lookupHost = dns.promises.lookup } = {}) {
        this.host = host;
        this.port = port;
        this.ttlMs = ttlMs;
        this.lookupHost = lookupHost;
        this.sessions = new Map();
        this.server = http.createServer((request, response) => this.handle(request, response));
    }

    cleanupExpiredSessions() {
        const now = Date.now();
        for (const [token, session] of this.sessions.entries()) {
            if (!session || session.expiresAt < now) this.sessions.delete(token);
        }
    }

    createSession({ url, headers = {}, cookies = '' } = {}) {
        if (typeof url !== 'string') throw new Error('URL cible absente de la session proxy.');
        const target = new URL(url);
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
            throw new Error('URL cible refusée par le proxy.');
        }
        this.cleanupExpiredSessions();
        const token = crypto.randomBytes(32).toString('base64url');
        const cleanHeaders = getAllowedStreamHeaders(headers);
        const cleanCookies = typeof cookies === 'string' && !/[\r\n]/.test(cookies)
            ? cookies.slice(0, 8192)
            : '';
        const session = {
            token,
            url: target.href,
            headers: cleanHeaders,
            cookies: cleanCookies,
            expiresAt: Date.now() + this.ttlMs
        };
        this.sessions.set(token, session);
        return session;
    }

    getLocalStreamUrl(token) {
        return 'http://' + this.host + ':' + this.port + '/s/' + token;
    }

    createStreamUrl({ url, headers = {}, cookies = '' } = {}) {
        if (!this.port) return url;
        const session = this.createSession({ url, headers, cookies });
        return this.getLocalStreamUrl(session.token);
    }

    createNestedStreamUrl(parentSession, url) {
        const session = this.createSession({
            url,
            headers: parentSession?.headers || {},
            cookies: parentSession?.cookies || ''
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
        if (!headers.cookie && session?.cookies) headers.cookie = session.cookies;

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
    corsHeaders
};
