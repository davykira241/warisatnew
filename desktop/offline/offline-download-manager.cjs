const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { classifyMediaResource } = require('../network/stream-classifier.cjs');
const { normalizeHttpUrl } = require('../security/url-validator.cjs');

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_SEGMENTS = 12000;
const MAX_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function sanitizeTitle(value, fallback = 'Vidéo WariSat') {
    const title = String(value || '').normalize('NFKC')
        .replace(/[<>:"\\/|?*\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[. ]+|[. ]+$/g, '')
        .slice(0, 100);
    return title || fallback;
}

function guessTitle(urlValue) {
    try {
        const url = new URL(urlValue);
        const leaf = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
        return sanitizeTitle(leaf.replace(/\.[a-z0-9]{1,8}$/i, '') || 'Vidéo WariSat');
    } catch {
        return 'Vidéo WariSat';
    }
}

function extensionForDirect(urlValue, contentType = '') {
    let extension = '';
    try {
        extension = path.extname(new URL(urlValue).pathname).slice(1).toLowerCase();
    } catch {}
    const allowed = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ts']);
    if (allowed.has(extension)) return extension;
    const mime = String(contentType).split(';', 1)[0].trim().toLowerCase();
    const byMime = new Map([
        ['video/mp4', 'mp4'],
        ['video/webm', 'webm'],
        ['video/quicktime', 'mov'],
        ['video/x-matroska', 'mkv'],
        ['video/mp2t', 'ts']
    ]);
    return byMime.get(mime) || null;
}

function mimeTypeForFile(filePath) {
    const extension = path.extname(filePath).toLowerCase();
    return ({
        '.m3u8': 'application/vnd.apple.mpegurl',
        '.mp4': 'video/mp4',
        '.m4v': 'video/mp4',
        '.m4s': 'video/iso.segment',
        '.webm': 'video/webm',
        '.mov': 'video/quicktime',
        '.mkv': 'video/x-matroska',
        '.ts': 'video/mp2t',
        '.aac': 'audio/aac',
        '.mp3': 'audio/mpeg',
        '.bin': 'application/octet-stream'
    })[extension] || 'application/octet-stream';
}

function extensionForHlsResource(contentType, isInit = false, sourceUrl = '') {
    const mime = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
    if (mime === 'video/mp2t' || mime === 'video/mpeg') return 'ts';
    if (mime === 'video/iso.segment' || mime === 'video/mp4' || mime === 'audio/mp4' || mime === 'application/mp4') {
        return isInit ? 'mp4' : 'm4s';
    }
    if (mime === 'audio/aac' || mime === 'audio/aacp') return 'aac';
    if (mime === 'audio/mpeg') return 'mp3';
    if (mime === 'video/webm') return 'webm';
    try {
        const sourceExtension = path.extname(new URL(sourceUrl).pathname).slice(1).toLowerCase();
        if (['ts', 'm4s', 'mp4', 'aac', 'mp3', 'webm'].includes(sourceExtension)) return sourceExtension;
    } catch {}
    return 'bin';
}

function parseHlsPlaylist(content) {
    const lines = String(content).replace(/^\uFEFF/, '').split(/\r?\n/);
    if (lines[0]?.trim() !== '#EXTM3U') {
        throw new Error('La source ne fournit pas une playlist HLS valide.');
    }

    if (/#EXT-X-SESSION-KEY\b/i.test(content)) {
        throw new Error('Cette playlist HLS contient une clé de session : le téléchargement hors ligne est désactivé.');
    }

    const variants = [];
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line.startsWith('#EXT-X-MEDIA:') && /\bURI="/i.test(line)) {
            throw new Error('Cette playlist utilise des pistes audio ou sous-titres séparés, non prises en charge hors ligne.');
        }
        if (line.startsWith('#EXT-X-STREAM-INF:')) {
            const uri = lines.slice(index + 1).find(candidate => candidate.trim() && !candidate.trim().startsWith('#'));
            if (!uri) throw new Error('Une variante de la playlist HLS est incomplète.');
            const bandwidth = Number(line.match(/\bBANDWIDTH=(\d+)/i)?.[1] || 0);
            variants.push({ bandwidth, url: uri.trim() });
        }
    }
    if (variants.length) {
        variants.sort((a, b) => b.bandwidth - a.bandwidth);
        return { kind: 'master', variantUrl: variants[0].url };
    }

    if (!lines.some(line => line.trim() === '#EXT-X-ENDLIST')) {
        throw new Error('Les flux HLS en direct ne peuvent pas être enregistrés pour une lecture hors ligne.');
    }
    if (/#EXT-X-(?:SESSION-KEY|PART|PRELOAD-HINT|RENDITION-REPORT|DEFINE)\b/i.test(content)) {
        throw new Error('Cette playlist HLS utilise une fonction non prise en charge pour le téléchargement hors ligne.');
    }
    if (/#EXT-X-BYTERANGE\b/i.test(content)) {
        throw new Error('Les segments HLS par plages d’octets ne sont pas pris en charge hors ligne.');
    }
    for (const line of lines) {
        if (!line.trim().startsWith('#EXT-X-KEY:')) continue;
        const method = line.match(/\bMETHOD=([^,]+)/i)?.[1]?.replace(/"/g, '').toUpperCase();
        if (method !== 'NONE') {
            throw new Error('Cette vidéo HLS est chiffrée ou protégée. Le téléchargement hors ligne est désactivé pour cette source.');
        }
    }
    const segmentUrls = lines.map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (!segmentUrls.length) throw new Error('La playlist HLS ne contient aucun segment vidéo.');
    if (segmentUrls.length > MAX_SEGMENTS) throw new Error('La playlist contient trop de segments pour un téléchargement sûr.');
    return { kind: 'media', lines, segmentUrls };
}

class OfflineDownloadManager {
    constructor({ rootPath, electronSession, streamManager, onProgress = () => {}, maxBytes = DEFAULT_MAX_BYTES, maxConcurrent = 2 } = {}) {
        if (!rootPath || !electronSession || !streamManager) {
            throw new Error('Le gestionnaire hors ligne nécessite un dossier, une session et le gestionnaire de flux.');
        }
        this.rootPath = rootPath;
        this.indexPath = path.join(rootPath, 'downloads.json');
        this.electronSession = electronSession;
        this.streamManager = streamManager;
        this.onProgress = typeof onProgress === 'function' ? onProgress : () => {};
        this.maxBytes = maxBytes;
        this.maxConcurrent = maxConcurrent;
        this.records = new Map();
        this.jobs = new Map();
        this.server = http.createServer((request, response) => { void this.serveLocalMedia(request, response); });
        this.port = 0;
    }

    async initialize() {
        await fs.mkdir(this.rootPath, { recursive: true });
        await this.loadIndex();
        const entries = await fs.readdir(this.rootPath, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory() && entry.name.endsWith('.partial')) {
                await fs.rm(path.join(this.rootPath, entry.name), { recursive: true, force: true });
            }
        }
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', resolve);
        });
        this.port = this.server.address().port;
        return { ready: true };
    }

    async loadIndex() {
        let parsed;
        try {
            parsed = JSON.parse(await fs.readFile(this.indexPath, 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') return;
            throw new Error('La bibliothèque hors ligne est illisible.', { cause: error });
        }
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        for (const item of items) {
            if (!item || typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(item.id) ||
                typeof item.entryName !== 'string' || path.basename(item.entryName) !== item.entryName ||
                !['file', 'hls'].includes(item.kind) || item.state !== 'completed') continue;
            try {
                const entryPath = path.join(this.rootPath, item.id, item.entryName);
                const stat = await fs.stat(entryPath);
                if (stat.isFile()) this.records.set(item.id, {
                    id: item.id,
                    title: sanitizeTitle(item.title),
                    kind: item.kind,
                    entryName: item.entryName,
                    size: Number.isFinite(item.size) ? item.size : stat.size,
                    completedAt: Number.isFinite(item.completedAt) ? item.completedAt : Date.now(),
                    state: 'completed'
                });
            } catch {}
        }
        await this.saveIndex();
    }

    async saveIndex() {
        const value = JSON.stringify({ version: 1, items: Array.from(this.records.values()) }, null, 2);
        const temporary = this.indexPath + '.tmp';
        await fs.writeFile(temporary, value, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(temporary, this.indexPath);
    }

    notify(payload) {
        try {
            this.onProgress({
                ...payload,
                downloadedBytes: Number(payload.downloadedBytes || 0),
                totalBytes: Number(payload.totalBytes || 0)
            });
        } catch {}
    }

    listDownloads() {
        const completed = Array.from(this.records.values()).sort((a, b) => b.completedAt - a.completedAt);
        const active = Array.from(this.jobs.values()).map(job => ({
            id: job.id, title: job.title, kind: job.kind, state: job.state,
            downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
        }));
        return { items: completed, active };
    }

    async startDownload({ stream, title } = {}) {
        if (this.jobs.size >= this.maxConcurrent) {
            throw new Error('Deux téléchargements sont déjà en cours. Attendez qu’un se termine.');
        }
        if (!stream || typeof stream.url !== 'string') throw new Error('Aucun flux vidéo valide n’a été détecté.');
        const url = normalizeHttpUrl(stream.url);
        if (!url) throw new Error('Seules les sources vidéo HTTP ou HTTPS peuvent être téléchargées.');
        const classification = classifyMediaResource(url, stream.mimeType || '', stream.resourceType || '');
        if (!classification || classification.type === 'segment' || classification.type === 'mpeg-ts') {
            throw new Error('Ce contenu ne semble pas être une vidéo téléchargeable.');
        }
        if (classification.type === 'dash' || classification.type === 'mpd') {
            throw new Error('Les flux DASH ne sont pas encore pris en charge par la bibliothèque hors ligne.');
        }
        const kind = classification.type === 'hls' ? 'hls' : 'file';
        if (kind === 'file' && !extensionForDirect(url, stream.mimeType || '')) {
            throw new Error('Format vidéo direct non pris en charge. Formats acceptés : MP4, M4V, WebM, MOV, MKV et TS.');
        }

        const id = crypto.randomUUID();
        const job = {
            id,
            title: sanitizeTitle(title, guessTitle(url)),
            kind,
            stream: {
                url,
                mimeType: String(stream.mimeType || '').slice(0, 160),
                resourceType: String(stream.resourceType || '').slice(0, 80),
                headers: stream.headers && typeof stream.headers === 'object' ? stream.headers : {}
            },
            state: 'downloading',
            downloadedBytes: 0,
            totalBytes: 0,
            controller: new AbortController()
        };
        this.jobs.set(id, job);
        this.notify({ id, title: job.title, kind, state: 'downloading', downloadedBytes: 0, totalBytes: 0 });
        void this.runJob(job);
        return { id, state: 'downloading', title: job.title };
    }

    async runJob(job) {
        const temporaryDirectory = path.join(this.rootPath, job.id + '.partial');
        const finalDirectory = path.join(this.rootPath, job.id);
        try {
            await fs.mkdir(temporaryDirectory, { recursive: false });
            const prepared = await this.streamManager.prepareBrowserPlayback(job.stream.url, {
                mimeType: job.stream.mimeType,
                headers: job.stream.headers,
                forceProxy: true,
                sessionTtlMs: MAX_SESSION_TTL_MS
            });
            if (!prepared?.proxied || typeof prepared.url !== 'string') {
                throw new Error('Le proxy sécurisé n’a pas pu préparer cette source au téléchargement.');
            }
            const entryName = job.kind === 'hls'
                ? await this.downloadHls(job, prepared.url, temporaryDirectory)
                : await this.downloadDirectFile(job, prepared.url, temporaryDirectory);
            if (job.controller.signal.aborted) throw new Error('Téléchargement annulé.');
            await fs.rename(temporaryDirectory, finalDirectory);
            const record = {
                id: job.id, title: job.title, kind: job.kind, entryName,
                size: job.downloadedBytes, completedAt: Date.now(), state: 'completed'
            };
            this.records.set(job.id, record);
            await this.saveIndex();
            job.state = 'completed';
            this.notify({
                id: job.id, title: job.title, kind: job.kind, state: 'completed',
                downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
            });
        } catch (error) {
            await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
            job.state = job.controller.signal.aborted ? 'cancelled' : 'error';
            this.notify({
                id: job.id, title: job.title, kind: job.kind, state: job.state,
                downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes,
                message: String(error?.message || 'Le téléchargement a échoué.').slice(0, 220)
            });
        } finally {
            this.jobs.delete(job.id);
        }
    }

    assertLocalProxyUrl(value) {
        let url;
        try { url = new URL(value); } catch { throw new Error('Adresse de téléchargement locale invalide.'); }
        const proxy = this.streamManager.streamProxy;
        if (!proxy || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
            Number(url.port) !== Number(proxy.port) || !url.pathname.startsWith('/s/')) {
            throw new Error('Le téléchargement a été bloqué : seule la passerelle média locale est autorisée.');
        }
        return url.href;
    }

    async fetchProxy(url, signal) {
        const localUrl = this.assertLocalProxyUrl(url);
        const response = await this.electronSession.fetch(localUrl, {
            method: 'GET', redirect: 'error', signal
        });
        if (!response.ok) throw new Error('La source vidéo a répondu avec le statut ' + response.status + '.');
        return response;
    }

    async readPlaylist(url, signal) {
        const response = await this.fetchProxy(url, signal);
        const reader = response.body?.getReader();
        if (!reader) throw new Error('La playlist HLS est vide.');
        const chunks = [];
        let bytes = 0;
        try {
            while (true) {
                const result = await reader.read();
                if (result.done) break;
                bytes += result.value.byteLength;
                if (bytes > MAX_PLAYLIST_BYTES) throw new Error('La playlist HLS est trop volumineuse.');
                chunks.push(Buffer.from(result.value));
            }
        } finally {
            reader.releaseLock();
        }
        return Buffer.concat(chunks).toString('utf8');
    }

    async downloadHls(job, initialUrl, directory) {
        let playlistUrl = initialUrl;
        let playlist = await this.readPlaylist(playlistUrl, job.controller.signal);
        let parsed = parseHlsPlaylist(playlist);
        if (parsed.kind === 'master') {
            playlistUrl = new URL(parsed.variantUrl, playlistUrl).href;
            playlist = await this.readPlaylist(playlistUrl, job.controller.signal);
            parsed = parseHlsPlaylist(playlist);
            if (parsed.kind !== 'media') throw new Error('La variante HLS sélectionnée n’est pas une playlist média.');
        }

        const resources = [];
        const outputLines = [];
        let segmentIndex = 0;
        let initIndex = 0;
        for (const rawLine of parsed.lines) {
            const line = rawLine.trim();
            if (!line) {
                outputLines.push('');
                continue;
            }
            if (line.startsWith('#EXT-X-MAP:')) {
                const match = line.match(/\bURI="([^"]+)"/i);
                if (!match) throw new Error('Une ressource d’initialisation HLS est invalide.');
                const localUrl = new URL(match[1], playlistUrl).href;
                const resourceIndex = resources.length;
                const placeholder = '__OFFLINE_RESOURCE_' + resourceIndex + '__';
                resources.push({
                    url: localUrl,
                    prefix: 'init-' + String(++initIndex).padStart(5, '0'),
                    placeholder,
                    lineIndex: outputLines.length,
                    isInit: true
                });
                outputLines.push(line.replace(match[1], placeholder));
                continue;
            }
            if (line.startsWith('#')) {
                if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:') || line.startsWith('#EXT-X-SESSION-DATA:')) continue;
                outputLines.push(rawLine);
                continue;
            }
            const localUrl = new URL(line, playlistUrl).href;
            const resourceIndex = resources.length;
            const placeholder = '__OFFLINE_RESOURCE_' + resourceIndex + '__';
            resources.push({
                url: localUrl,
                prefix: 'segment-' + String(++segmentIndex).padStart(5, '0'),
                placeholder,
                lineIndex: outputLines.length,
                isInit: false
            });
            outputLines.push(placeholder);
        }
        if (!segmentIndex) throw new Error('Aucun segment vidéo exploitable n’a été trouvé.');

        let next = 0;
        let failure = null;
        const worker = async () => {
            while (!failure) {
                const index = next++;
                if (index >= resources.length) return;
                const resource = resources[index];
                try {
                    const response = await this.fetchProxy(resource.url, job.controller.signal);
                    const token = new URL(resource.url).pathname.split('/').filter(Boolean).at(-1);
                    const sourceUrl = this.streamManager.streamProxy.sessions.get(token)?.url || '';
                    const extension = extensionForHlsResource(
                        response.headers.get('content-type'),
                        resource.isInit,
                        sourceUrl
                    );
                    const relativeName = resource.prefix + '.' + extension;
                    outputLines[resource.lineIndex] = outputLines[resource.lineIndex].replace(resource.placeholder, relativeName);
                    await this.writeResponse(response, path.join(directory, relativeName), job);
                } catch (error) {
                    failure = error;
                    return;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(3, resources.length) }, () => worker()));
        if (failure) throw failure;
        await fs.writeFile(path.join(directory, 'index.m3u8'), outputLines.join('\n') + '\n', {
            encoding: 'utf8', mode: 0o600
        });
        return 'index.m3u8';
    }

    async downloadDirectFile(job, proxyUrl, directory) {
        const response = await this.fetchProxy(proxyUrl, job.controller.signal);
        const extension = extensionForDirect(job.stream.url, response.headers.get('content-type') || job.stream.mimeType);
        if (!extension) throw new Error('Le serveur ne fournit pas un format vidéo direct accepté.');
        const length = Number(response.headers.get('content-length') || 0);
        if (length > this.maxBytes) throw new Error('Cette vidéo dépasse la limite de stockage autorisée (20 Go).');
        job.totalBytes = Number.isFinite(length) ? length : 0;
        const entryName = 'video.' + extension;
        await this.writeResponse(response, path.join(directory, entryName), job);
        return entryName;
    }

    async writeResponse(response, filePath, job) {
        if (!response.body) throw new Error('La source vidéo n’a renvoyé aucun contenu.');
        const length = Number(response.headers.get('content-length') || 0);
        if (length > this.maxBytes || job.downloadedBytes + length > this.maxBytes) {
            throw new Error('Le téléchargement dépasserait la limite de stockage de 20 Go.');
        }
        if (job.kind === 'hls' && length > 0) job.totalBytes += length;
        else if (job.kind === 'file' && length > 0) job.totalBytes = length;
        let fileBytes = 0;
        let nextProgressAt = job.downloadedBytes + 256 * 1024;
        const meter = new Transform({
            transform: (chunk, _encoding, callback) => {
                fileBytes += chunk.length;
                if (job.downloadedBytes + chunk.length > this.maxBytes) {
                    callback(new Error('La limite de stockage de 20 Go est atteinte.'));
                    return;
                }
                job.downloadedBytes += chunk.length;
                if (job.downloadedBytes >= nextProgressAt) {
                    nextProgressAt = job.downloadedBytes + 256 * 1024;
                    this.notify({
                        id: job.id, title: job.title, kind: job.kind, state: 'downloading',
                        downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
                    });
                }
                callback(null, chunk);
            }
        });
        await pipeline(
            Readable.fromWeb(response.body),
            meter,
            createWriteStream(filePath, { flags: 'wx', mode: 0o600 }),
            { signal: job.controller.signal }
        );
        if (length > 0 && fileBytes !== length) {
            throw new Error('Le téléchargement est incomplet : la taille reçue ne correspond pas à la source.');
        }
        this.notify({
            id: job.id, title: job.title, kind: job.kind, state: 'downloading',
            downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
        });
    }

    cancelDownload(id) {
        const job = this.jobs.get(id);
        if (!job) return { success: false };
        job.controller.abort();
        return { success: true };
    }

    async deleteDownload(id) {
        const job = this.jobs.get(id);
        if (job) {
            job.controller.abort();
            return { success: false, reason: 'downloading' };
        }
        const record = this.records.get(id);
        if (!record) return { success: false, reason: 'not-found' };
        await fs.rm(path.join(this.rootPath, id), { recursive: true, force: true });
        this.records.delete(id);
        await this.saveIndex();
        return { success: true };
    }

    getPlaybackUrl(id) {
        const record = this.records.get(id);
        if (!record || record.state !== 'completed') throw new Error('Ce téléchargement n’est pas disponible hors ligne.');
        return 'http://127.0.0.1:' + this.port + '/offline/' + record.id + '/' + encodeURIComponent(record.entryName);
    }

    async serveLocalMedia(request, response) {
        if (!['GET', 'HEAD'].includes(request.method || '')) {
            response.writeHead(405, { Allow: 'GET, HEAD' }).end();
            return;
        }
        let url;
        try { url = new URL(request.url, 'http://127.0.0.1:' + this.port); } catch {
            response.writeHead(400).end();
            return;
        }
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length !== 3 || parts[0] !== 'offline') {
            response.writeHead(404).end();
            return;
        }
        const record = this.records.get(parts[1]);
        if (!record || record.state !== 'completed') {
            response.writeHead(404).end();
            return;
        }
        let relativeName;
        try { relativeName = decodeURIComponent(parts[2]); } catch {
            response.writeHead(400).end();
            return;
        }
        if (!relativeName || relativeName.includes('/') || relativeName.includes('\\') ||
            relativeName === '.' || relativeName === '..' || path.basename(relativeName) !== relativeName) {
            response.writeHead(400).end();
            return;
        }
        const directory = path.join(this.rootPath, record.id);
        const filePath = path.join(directory, relativeName);
        try {
            const realDirectory = await fs.realpath(directory);
            const realFile = await fs.realpath(filePath);
            if (!realFile.startsWith(realDirectory + path.sep)) {
                response.writeHead(403).end();
                return;
            }
            const stat = await fs.stat(realFile);
            if (!stat.isFile()) {
                response.writeHead(404).end();
                return;
            }
            const headers = {
                'content-type': mimeTypeForFile(realFile),
                'accept-ranges': 'bytes',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff'
            };
            let start = 0;
            let end = stat.size - 1;
            let status = 200;
            const range = request.headers.range;
            if (range) {
                const match = /^bytes=(\d*)-(\d*)$/.exec(range);
                if (!match || (!match[1] && !match[2])) {
                    response.writeHead(416, { 'content-range': 'bytes */' + stat.size }).end();
                    return;
                }
                if (!match[1]) {
                    const suffixLength = Number(match[2]);
                    start = Math.max(0, stat.size - suffixLength);
                    end = stat.size - 1;
                } else {
                    start = Number(match[1]);
                    end = match[2] ? Number(match[2]) : stat.size - 1;
                }
                if (start > end || start >= stat.size) {
                    response.writeHead(416, { 'content-range': 'bytes */' + stat.size }).end();
                    return;
                }
                end = Math.min(end, stat.size - 1);
                status = 206;
                headers['content-range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
            }
            headers['content-length'] = String(Math.max(0, end - start + 1));
            response.writeHead(status, headers);
            if (request.method === 'HEAD') {
                response.end();
                return;
            }
            const readStream = createReadStream(realFile, { start, end });
            readStream.on('error', () => response.destroy());
            readStream.pipe(response);
        } catch {
            if (!response.headersSent) response.writeHead(404).end();
            else response.destroy();
        }
    }

    async close() {
        for (const job of this.jobs.values()) job.controller.abort();
        await new Promise(resolve => {
            if (!this.server.listening) return resolve();
            this.server.close(resolve);
        });
    }
}

module.exports = {
    OfflineDownloadManager,
    sanitizeTitle,
    guessTitle,
    extensionForDirect,
    parseHlsPlaylist,
    mimeTypeForFile,
    DEFAULT_MAX_BYTES,
    MAX_SESSION_TTL_MS
};
