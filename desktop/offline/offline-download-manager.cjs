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

class OfflineDownloadManager {
    constructor({ rootPath, electronSession, streamManager, hlsRunner = null, onProgress = () => {}, maxBytes = DEFAULT_MAX_BYTES, maxConcurrent = 2 } = {}) {
        if (!rootPath || !electronSession || !streamManager) {
            throw new Error('Le gestionnaire hors ligne nécessite un dossier, une session et le gestionnaire de flux.');
        }
        this.rootPath = rootPath;
        this.indexPath = path.join(rootPath, 'downloads.json');
        this.electronSession = electronSession;
        this.streamManager = streamManager;
        this.hlsRunner = hlsRunner;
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

    reportProxyTransfer(transferId, byteCount) {
        const job = this.jobs.get(transferId);
        if (!job || job.kind !== 'hls' || job.state !== 'downloading' || job.limitExceeded) return false;
        const increment = Math.max(0, Math.floor(Number(byteCount) || 0));
        if (!increment) return false;

        job.downloadedBytes += increment;
        if (job.downloadedBytes > this.maxBytes) {
            job.limitExceeded = true;
            job.controller.abort();
            return false;
        }

        if (job.downloadedBytes - job.progressBytesNotified >= 256 * 1024) {
            job.progressBytesNotified = job.downloadedBytes;
            this.notify({
                id: job.id,
                title: job.title,
                kind: job.kind,
                state: 'downloading',
                downloadedBytes: job.downloadedBytes,
                totalBytes: 0
            });
        }
        return true;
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
        if (!classification || classification.type === 'segment') {
            throw new Error('Ce contenu ne semble pas être une vidéo téléchargeable.');
        }
        if (classification.type === 'dash' || classification.type === 'mpd') {
            throw new Error('Les flux DASH ne sont pas encore pris en charge par la bibliothèque hors ligne.');
        }
        const kind = classification.type === 'hls' ? 'hls' : 'file';
        if (kind === 'hls' && (!this.hlsRunner || typeof this.hlsRunner.download !== 'function')) {
            throw new Error('Le moteur HLS intégré est indisponible. Réinstallez une version complète de WariSat Desktop.');
        }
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
            progressBytesNotified: 0,
            limitExceeded: false,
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
                sessionTtlMs: MAX_SESSION_TTL_MS,
                transferId: job.kind === 'hls' ? job.id : undefined
            });
            if (!prepared?.proxied || typeof prepared.url !== 'string') {
                throw new Error('Le proxy sécurisé n’a pas pu préparer cette source au téléchargement.');
            }
            const entryName = job.kind === 'hls'
                ? await this.downloadHlsWithRunner(job, prepared.url, temporaryDirectory)
                : await this.downloadDirectFile(job, prepared.url, temporaryDirectory);
            if (job.controller.signal.aborted) {
                if (job.limitExceeded) throw new Error('Le téléchargement a dépassé la limite de stockage de 20 Go.');
                throw new Error('Téléchargement annulé.');
            }
            if (job.kind === 'hls') {
                const finalFile = await fs.stat(path.join(temporaryDirectory, entryName));
                job.downloadedBytes = Math.max(job.downloadedBytes, finalFile.size);
            }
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
            job.state = job.controller.signal.aborted && !job.limitExceeded ? 'cancelled' : 'error';
            this.notify({
                id: job.id, title: job.title, kind: job.kind, state: job.state,
                downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes,
                message: (job.limitExceeded ? 'Le téléchargement a dépassé la limite de stockage autorisée (20 Go).' : String(error?.message || 'Le téléchargement a échoué.')).slice(0, 220)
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

    async downloadHlsWithRunner(job, proxyUrl, directory) {
        if (!this.hlsRunner) throw new Error('Le moteur HLS intégré est indisponible.');

        const outputDirectory = path.join(directory, 'engine-output');
        const temporaryDirectory = path.join(directory, 'engine-work');
        await fs.mkdir(outputDirectory, { recursive: true });
        await fs.mkdir(temporaryDirectory, { recursive: true });

        const result = await this.hlsRunner.download({
            url: proxyUrl,
            outputDirectory,
            temporaryDirectory,
            signal: job.controller.signal
        });
        if (job.controller.signal.aborted) {
            if (job.limitExceeded) throw new Error('Le téléchargement a dépassé la limite de stockage autorisée (20 Go).');
            throw new Error('Téléchargement annulé.');
        }
        if (!result || typeof result.filePath !== 'string') {
            throw new Error('Le moteur HLS n’a pas fourni de fichier vidéo final.');
        }

        const outputRoot = path.resolve(outputDirectory);
        const sourcePath = path.resolve(result.filePath);
        const relativePath = path.relative(outputRoot, sourcePath);
        if (!relativePath || relativePath === '..' || relativePath.startsWith('..' + path.sep) || path.isAbsolute(relativePath)) {
            throw new Error('Le moteur HLS a renvoyé un chemin de fichier hors du dossier temporaire autorisé.');
        }

        const extension = path.extname(sourcePath).toLowerCase();
        if (!['.mkv', '.mp4', '.m4v', '.webm', '.mov', '.ts'].includes(extension)) {
            throw new Error('Le moteur HLS a généré un format vidéo final non pris en charge.');
        }

        const stat = await fs.stat(sourcePath);
        if (!stat.isFile() || stat.size <= 0) {
            throw new Error('Le fichier vidéo HLS généré est vide ou invalide.');
        }
        if (stat.size > this.maxBytes || job.downloadedBytes > this.maxBytes) {
            job.limitExceeded = true;
            throw new Error('Le téléchargement a dépassé la limite de stockage autorisée (20 Go).');
        }

        const entryName = 'video' + extension;
        await fs.rename(sourcePath, path.join(directory, entryName));
        await fs.rm(outputDirectory, { recursive: true, force: true });
        await fs.rm(temporaryDirectory, { recursive: true, force: true });
        return entryName;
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
        if (job.kind === 'file' && length > 0) job.totalBytes = length;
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
    mimeTypeForFile,
    DEFAULT_MAX_BYTES,
    MAX_SESSION_TTL_MS
};
