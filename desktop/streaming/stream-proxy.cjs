const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const crypto = require('node:crypto');

function isPrivateAddress(address) {
    if (net.isIPv4(address)) {
        const parts = address.split('.').map(Number);
        return parts[0] === 10 ||
            parts[0] === 127 ||
            (parts[0] === 169 && parts[1] === 254) ||
            (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
            (parts[0] === 192 && parts[1] === 168) ||
            parts[0] === 0;
    }
    if (net.isIPv6(address)) {
        return address === '::1' || address.startsWith('fc') || address.startsWith('fd') ||
            address.startsWith('fe8') || address.startsWith('fe9') ||
            address.startsWith('fea') || address.startsWith('feb');
    }
    return true;
}

class StreamProxy {
    constructor({ host = '127.0.0.1', port = 0, ttlMs = 15 * 60 * 1000 } = {}) {
        this.host = host;
        this.port = port;
        this.ttlMs = ttlMs;
        this.sessions = new Map();
        this.server = http.createServer((request, response) => this.handle(request, response));
    }

    createSession() {
        const token = crypto.randomBytes(32).toString('base64url');
        const id = crypto.randomBytes(16).toString('hex');
        const session = { token, id, expiresAt: Date.now() + this.ttlMs };
        this.sessions.set(token, session);
        return session;
    }

    async start() {
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.port, this.host, resolve);
        });
        this.port = this.server.address().port;
        return `http://${this.host}:${this.port}`;
    }

    close() {
        return new Promise(resolve => this.server.close(resolve));
    }

    async handle(request, response) {
        if (!['GET', 'HEAD'].includes(request.method || '')) {
            response.writeHead(405).end();
            return;
        }
        const url = new URL(request.url, `http://${this.host}:${this.port}`);
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts[0] !== 's' || !parts[1]) {
            response.writeHead(404).end();
            return;
        }
        const session = this.sessions.get(parts[1]);
        if (!session || session.expiresAt < Date.now()) {
            response.writeHead(403).end();
            return;
        }
        const target = url.searchParams.get('u');
        if (!target) {
            response.writeHead(400).end();
            return;
        }
        try {
            await this.proxyFetch(target, request, response);
        } catch (error) {
            if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'text/plain' }).end('Flux inaccessible');
            else response.destroy();
        }
    }

    async resolvePublicHost(hostname) {
        const addresses = await dns.promises.resolve(hostname);
        if (!addresses.length || addresses.some(isPrivateAddress)) {
            throw new Error('Adresse réseau privée refusée');
        }
    }

    async proxyFetch(targetValue, request, response, redirects = 0) {
        if (redirects > 5) throw new Error('Nombre maximal de redirections dépassé');
        let target;
        try {
            target = new URL(targetValue);
        } catch {
            throw new Error('URL cible invalide');
        }
        if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Protocole refusé');
        await this.resolvePublicHost(target.hostname);
        const headers = {};
        if (request.headers.range) headers.range = request.headers.range;
        if (request.headers['user-agent']) headers['user-agent'] = request.headers['user-agent'];
        const transport = target.protocol === 'https:' ? https : http;
        const upstream = transport.request(target, {
            method: request.method,
            headers,
            timeout: 15000
        }, upstreamResponse => {
            if ([301, 302, 303, 307, 308].includes(upstreamResponse.statusCode) && upstreamResponse.headers.location) {
                upstreamResponse.resume();
                void this.proxyFetch(new URL(upstreamResponse.headers.location, target).href, request, response, redirects + 1);
                return;
            }
            const status = upstreamResponse.statusCode || 502;
            const passthrough = {};
            for (const name of ['content-type', 'content-length', 'accept-ranges', 'content-range', 'etag', 'last-modified']) {
                if (upstreamResponse.headers[name] !== undefined) passthrough[name] = upstreamResponse.headers[name];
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
            if (!response.headersSent) response.writeHead(502).end();
            else response.destroy(error);
        });
        upstream.end();
    }
}

module.exports = { StreamProxy, isPrivateAddress };
