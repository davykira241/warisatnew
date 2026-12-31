const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream, mkdirSync } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { classifyMediaResource, extensionFromContentDisposition } = require('../network/stream-classifier.cjs');
const { normalizeHttpUrl } = require('../security/url-validator.cjs');
const { isSafeFilmImageUrl, normalizeFilmMetadata, normalizeStoredFilmMetadata } = require('./film-page-metadata.cjs');
const { inspectHlsManifest, isCompleteVodPlaylist } = require('./hls-manifest-inspector.cjs');

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const OFFLINE_STREAM_HIGH_WATER_MARK = 1024 * 1024;
const OFFLINE_PROGRESS_INTERVAL_BYTES = 1024 * 1024;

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

function filenameFromContentDisposition(value) {
    const header = String(value || '');
    const encoded = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    const quoted = header.match(/filename\s*=\s*"([^"]+)"/i);
    const plain = header.match(/filename\s*=\s*([^;]+)/i);
    const raw = encoded?.[1] || quoted?.[1] || plain?.[1] || '';
    if (!raw) return '';
    let name = raw.trim();
    try { name = decodeURIComponent(name); } catch {}
    return name.split(/[\\/]/).pop().slice(0, 180);
}
function extensionForDirect(urlValue, contentType = '', responseHeaders = {}) {
    let extension = '';
    try {
        extension = path.extname(new URL(urlValue).pathname).slice(1).toLowerCase();
    } catch {}
    const allowed = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ts', 'avi']);
    if (allowed.has(extension)) return extension;
    const dispositionExtension = extensionFromContentDisposition(responseHeaders?.['content-disposition'] || responseHeaders?.['Content-Disposition']);
    if (allowed.has(dispositionExtension)) return dispositionExtension;
    const mime = String(contentType).split(';', 1)[0].trim().toLowerCase();
    const byMime = new Map([
        ['video/mp4', 'mp4'],
        ['video/webm', 'webm'],
        ['video/quicktime', 'mov'],
        ['video/x-matroska', 'mkv'],
        ['video/mp2t', 'ts'],
        ['video/x-msvideo', 'avi'],
        ['video/avi', 'avi']
    ]);
    return byMime.get(mime) || null;
}

function safeCoverFileName(value) {
    return typeof value === 'string' && /^(?:poster|backdrop)\.(?:jpg|png|webp|avif)$/i.test(value)
        ? value
        : '';
}

function imageExtensionForMime(value) {
    const mime = String(value || '').split(';', 1)[0].trim().toLowerCase();
    return ({
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/avif': '.avif'
    })[mime] || '';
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
        '.avi': 'video/x-msvideo',
        '.aac': 'audio/aac',
        '.mp3': 'audio/mpeg',
        '.bin': 'application/octet-stream'
    })[extension] || 'application/octet-stream';
}

async function readLimitedResponseText(response, maxBytes = 512 * 1024) {
    if (!response?.body || typeof response.body.getReader !== 'function') {
        throw new Error('La playlist HLS n’a renvoyé aucun contenu lisible.');
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) break;
            const chunk = Buffer.from(result.value);
            total += chunk.length;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                throw new Error('La playlist HLS dépasse la taille maximale d’analyse.');
            }
            chunks.push(chunk);
        }
    } finally {
        try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks, total).toString('utf8');
}

class OfflineDownloadManager {
    constructor({ rootPath, electronSession, streamManager, hlsRunner = null, onProgress = () => {}, onMetadataUpdated = () => {}, maxBytes = DEFAULT_MAX_BYTES, maxConcurrent = 2 } = {}) {
        if (!rootPath || !electronSession || !streamManager) {
            throw new Error('Le gestionnaire hors ligne nécessite un dossier, une session et le gestionnaire de flux.');
        }
        this.rootPath = rootPath;
        this.indexPath = path.join(rootPath, 'downloads.json');
        this.incomingPath = path.join(rootPath, '.incoming');
        this.electronSession = electronSession;
        this.streamManager = streamManager;
        this.hlsRunner = hlsRunner;
        this.onProgress = typeof onProgress === 'function' ? onProgress : () => {};
        this.onMetadataUpdated = typeof onMetadataUpdated === 'function' ? onMetadataUpdated : () => {};
        this.maxBytes = maxBytes;
        this.maxConcurrent = maxConcurrent;
        this.records = new Map();
        this.jobs = new Map();
        this.metadataTasks = new Set();
        this.server = http.createServer((request, response) => { void this.serveLocalMedia(request, response); });
        this.port = 0;
    }

    async initialize() {
        await fs.mkdir(this.rootPath, { recursive: true });
        await this.loadIndex();
        const entries = await fs.readdir(this.rootPath, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory() && (entry.name.endsWith('.partial') || entry.name === '.incoming')) {
                await fs.rm(path.join(this.rootPath, entry.name), { recursive: true, force: true });
            }
        }
        await fs.mkdir(this.incomingPath, { recursive: true });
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
                    source: item.source === 'site' ? 'site' : 'warisat',
                    entryName: item.entryName,
                    size: Number.isFinite(item.size) ? item.size : stat.size,
                    completedAt: Number.isFinite(item.completedAt) ? item.completedAt : Date.now(),
                    metadata: normalizeStoredFilmMetadata(item.metadata),
                    posterFile: safeCoverFileName(item.posterFile),
                    backdropFile: safeCoverFileName(item.backdropFile),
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
        const completed = Array.from(this.records.values())
            .sort((a, b) => b.completedAt - a.completedAt)
            .map(record => ({
                ...record,
                posterUrl: record.posterFile ? this.getCoverUrl(record.id, 'poster') : (record.metadata?.posterUrl || ''),
                backdropUrl: record.backdropFile ? this.getCoverUrl(record.id, 'backdrop') : (record.metadata?.backdropUrl || ''),
                posterOffline: Boolean(record.posterFile),
                backdropOffline: Boolean(record.backdropFile)
            }));
        const active = Array.from(this.jobs.values()).map(job => ({
            id: job.id, title: job.title, kind: job.kind, source: job.external ? 'site' : 'warisat',
            state: job.state, downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
        }));
        return { items: completed, active };
    }

    startExternalDownload({ fileName, mimeType = '', contentDisposition = '', totalBytes = 0, cancel = null } = {}) {
        if (this.jobs.size >= this.maxConcurrent) {
            throw new Error('Deux téléchargements sont déjà en cours. Attendez qu’un se termine.');
        }
        const suppliedName = String(fileName || '').split(/[\\/]/).pop().trim().slice(0, 180);
        const dispositionName = filenameFromContentDisposition(contentDisposition);
        const supported = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ts', 'avi']);
        const suppliedExtension = path.extname(suppliedName).slice(1).toLowerCase();
        const rawName = supported.has(suppliedExtension) ? suppliedName : (dispositionName || suppliedName);
        const safeName = rawName.replace(/[<>:"|?*]/g, '_').replace(/[\u0000-\u001f]/g, '_');
        const extension = path.extname(safeName).slice(1).toLowerCase();
        const resolvedExtension = supported.has(extension)
            ? extension
            : extensionFromContentDisposition(contentDisposition) || extensionForDirect('https://download.invalid/video', mimeType);
        if (!resolvedExtension) {
            throw new Error('Le téléchargement du site Films ne correspond pas à un format vidéo accepté (MP4, MKV, TS, AVI, WebM…).');
        }
        const expectedBytes = Number(totalBytes || 0);
        if (expectedBytes > this.maxBytes) {
            throw new Error('Cette vidéo dépasse la limite de stockage autorisée (20 Go).');
        }

        const id = crypto.randomUUID();
        const directory = path.join(this.incomingPath, id);
        mkdirSync(directory, { recursive: false, mode: 0o700 });
        const filePath = path.join(directory, 'source.' + resolvedExtension);
        const title = sanitizeTitle(safeName.replace(/\.[^.]+$/, '') || 'Vidéo WariSat');
        const job = {
            id, title, kind: 'file', external: true, externalFilePath: filePath,
            externalDirectory: directory, externalExtension: resolvedExtension,
            cancelExternal: typeof cancel === 'function' ? cancel : null,
            state: 'downloading', downloadedBytes: 0,
            totalBytes: Number.isFinite(expectedBytes) ? Math.max(0, expectedBytes) : 0,
            metadata: null, progressBytesNotified: 0, limitExceeded: false, controller: new AbortController()
        };
        this.jobs.set(id, job);
        this.notify({
            id, title, kind: 'file', source: 'site', state: 'downloading',
            downloadedBytes: 0, totalBytes: job.totalBytes
        });
        return { id, title, filePath };
    }

    async setDownloadMetadata(id, value) {
        const metadata = normalizeFilmMetadata(value);
        if (!metadata) return { success: false, reason: 'metadata-unavailable' };
        // Si le fichier final existe déjà, toujours enrichir l'enregistrement final.
        // Cela évite de perdre les métadonnées dans la courte fenêtre avant le finally de runJob().
        if (this.records.has(id)) return this.updateDownloadMetadata(id, metadata);
        const job = this.jobs.get(id);
        if (job && job.state === 'downloading') {
            job.metadata = metadata;
            return { success: true, pending: true };
        }
        return { success: false, reason: 'download-not-found' };
    }

    async setExternalDownloadMetadata(id, value) {
        return this.setDownloadMetadata(id, value);
    }

    async cacheMetadataImage(directory, value, baseName) {
        if (!isSafeFilmImageUrl(value)) return '';
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6500);
        timer.unref?.();
        try {
            const response = await this.electronSession.fetch(value, {
                method: 'GET',
                redirect: 'follow',
                signal: controller.signal,
                headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg;q=0.9,*/*;q=0.2' }
            });
            if (!response.ok || !isSafeFilmImageUrl(response.url || value)) return '';
            const extension = imageExtensionForMime(response.headers?.get?.('content-type'));
            if (!extension) return '';
            const declaredSize = Number(response.headers?.get?.('content-length') || 0);
            if (declaredSize > 6 * 1024 * 1024) return '';
            const bytes = Buffer.from(await response.arrayBuffer());
            if (!bytes.length || bytes.length > 6 * 1024 * 1024) return '';
            const fileName = baseName + extension;
            const temporaryPath = path.join(directory, fileName + '.tmp');
            const targetPath = path.join(directory, fileName);
            await fs.writeFile(temporaryPath, bytes, { mode: 0o600 });
            await fs.rm(targetPath, { force: true }).catch(() => {});
            await fs.rename(temporaryPath, targetPath);
            for (const otherExtension of ['.jpg', '.png', '.webp', '.avif']) {
                if (otherExtension !== extension) {
                    await fs.rm(path.join(directory, baseName + otherExtension), { force: true }).catch(() => {});
                }
            }
            return fileName;
        } catch {
            return '';
        } finally {
            clearTimeout(timer);
        }
    }

    async updateDownloadMetadata(id, value) {
        const record = this.records.get(id);
        if (!record) return { success: false, reason: 'download-not-found' };
        const metadata = normalizeFilmMetadata(value);
        if (!metadata) throw new Error('Les informations du film sont invalides.');
        const directory = path.join(this.rootPath, record.id);
        record.metadata = normalizeStoredFilmMetadata(metadata);
        if (metadata.title) record.title = metadata.title;
        const [posterFile, backdropFile] = await Promise.all([
            metadata.posterUrl
                ? this.cacheMetadataImage(directory, metadata.posterUrl, 'poster')
                : Promise.resolve(''),
            metadata.backdropUrl
                ? this.cacheMetadataImage(directory, metadata.backdropUrl, 'backdrop')
                : Promise.resolve('')
        ]);
        if (posterFile) record.posterFile = posterFile;
        if (backdropFile) record.backdropFile = backdropFile;
        await this.saveIndex();
        const updated = {
            ...record,
            posterUrl: record.posterFile ? this.getCoverUrl(record.id, 'poster') : (record.metadata?.posterUrl || ''),
            backdropUrl: record.backdropFile ? this.getCoverUrl(record.id, 'backdrop') : (record.metadata?.backdropUrl || ''),
            posterOffline: Boolean(record.posterFile),
            backdropOffline: Boolean(record.backdropFile)
        };
        try { this.onMetadataUpdated(updated); } catch {}
        return { success: true, item: updated };
    }

    scheduleMetadataUpdate(id, value) {
        let task;
        task = Promise.resolve()
            .then(() => this.updateDownloadMetadata(id, value))
            .catch(error => {
                console.warn('Mise en cache des métadonnées du film impossible :', error.message);
                return { success: false, reason: 'metadata-cache-failed' };
            })
            .finally(() => this.metadataTasks.delete(task));
        this.metadataTasks.add(task);
        return task;
    }

    reportExternalDownloadProgress(id, receivedBytes, totalBytes = 0) {
        const job = this.jobs.get(id);
        if (!job?.external || job.state !== 'downloading' || job.limitExceeded) return false;
        const received = Math.max(0, Math.floor(Number(receivedBytes) || 0));
        const total = Math.max(0, Math.floor(Number(totalBytes) || 0));
        if (received > this.maxBytes || total > this.maxBytes) {
            job.limitExceeded = true;
            return false;
        }
        job.downloadedBytes = received;
        if (total > 0) job.totalBytes = total;
        this.notify({
            id, title: job.title, kind: 'file', source: 'site', state: 'downloading',
            downloadedBytes: received, totalBytes: job.totalBytes
        });
        return true;
    }

    async completeExternalDownload(id) {
        const job = this.jobs.get(id);
        if (!job?.external) throw new Error('Téléchargement natif Films introuvable.');
        try {
            if (job.limitExceeded) throw new Error('La limite de stockage de 20 Go a été dépassée.');
            const stat = await fs.stat(job.externalFilePath);
            if (!stat.isFile() || stat.size <= 0) throw new Error('Le site Films n’a fourni aucun fichier vidéo exploitable.');
            if (stat.size > this.maxBytes) throw new Error('Le téléchargement dépasse la limite de stockage autorisée (20 Go).');

            const finalDirectory = path.join(this.rootPath, job.id);
            await fs.mkdir(finalDirectory, { recursive: false });
            const entryName = 'video.' + job.externalExtension;
            await fs.rename(job.externalFilePath, path.join(finalDirectory, entryName));
            const record = {
                id: job.id, title: job.title, kind: 'file', source: 'site', entryName,
                size: stat.size, completedAt: Date.now(), metadata: null,
                posterFile: '', backdropFile: '', state: 'completed'
            };
            this.records.set(job.id, record);
            try {
                await this.saveIndex();
            } catch (error) {
                this.records.delete(job.id);
                await fs.rm(finalDirectory, { recursive: true, force: true });
                throw error;
            }
            this.jobs.delete(job.id);
            await fs.rm(job.externalDirectory, { recursive: true, force: true }).catch(() => {});
            job.state = 'completed';
            job.downloadedBytes = stat.size;
            job.totalBytes = stat.size;
            this.notify({
                id: job.id, title: job.title, kind: 'file', source: 'site', state: 'completed',
                downloadedBytes: stat.size, totalBytes: stat.size
            });
            if (job.metadata) this.scheduleMetadataUpdate(job.id, job.metadata);
            return record;
        } catch (error) {
            await this.failExternalDownload(id, error.message, false);
            throw error;
        }
    }

    async failExternalDownload(id, message = 'Le téléchargement lancé depuis le site Films a échoué.', cancelled = false) {
        const job = this.jobs.get(id);
        if (!job?.external) return { success: false };
        this.jobs.delete(id);
        await fs.rm(job.externalDirectory, { recursive: true, force: true }).catch(() => {});
        job.state = cancelled ? 'cancelled' : 'error';
        const detail = job.limitExceeded
            ? 'La limite de stockage de 20 Go a été dépassée.'
            : String(message || 'Le téléchargement a échoué.').slice(0, 220);
        this.notify({
            id: job.id, title: job.title, kind: 'file', source: 'site', state: job.state,
            downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes, message: detail
        });
        return { success: true };
    }

    async fetchLocalHlsManifest(value) {
        const localUrl = this.assertLocalProxyUrl(value);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        timer.unref?.();
        try {
            const response = await this.electronSession.fetch(localUrl, {
                method: 'GET', redirect: 'error', signal: controller.signal
            });
            if (!response.ok) throw new Error('La playlist HLS a répondu avec le statut ' + response.status + '.');
            const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
            if (contentType && !contentType.includes('mpegurl') && !contentType.includes('octet-stream') && !contentType.startsWith('text/')) {
                throw new Error('La réponse du serveur n’est pas une playlist HLS.');
            }
            return inspectHlsManifest(await readLimitedResponseText(response));
        } catch (error) {
            if (controller.signal.aborted) throw new Error('La playlist HLS n’a pas répondu dans le délai d’analyse.');
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    async inspectHlsSource(stream) {
        const prepared = await this.streamManager.prepareBrowserPlayback(stream.url, {
            mimeType: stream.mimeType || 'application/vnd.apple.mpegurl',
            headers: stream.headers || {},
            forceProxy: true,
            sessionTtlMs: 120000
        });
        if (!prepared?.proxied || typeof prepared.url !== 'string') {
            throw new Error('Le proxy local n’a pas préparé la playlist HLS.');
        }
        const root = await this.fetchLocalHlsManifest(prepared.url);
        if (!root.valid) return { eligible: false, reasonCode: 'invalid-manifest' };
        if (root.hasEncryption) return { eligible: false, reasonCode: 'encrypted-or-protected' };

        if (!root.isMaster) {
            if (!isCompleteVodPlaylist(root)) return { eligible: false, reasonCode: 'live-or-incomplete' };
            return {
                eligible: true, kind: 'hls-media-vod', reasonCode: 'complete-vod-playlist',
                manifest: {
                    isCompleteVodMedia: true, hasSeparateAudio: false, variantCount: 0,
                    verifiedVideoVariantCount: 0, verifiedAudioRenditionCount: 0
                }
            };
        }

        const variants = root.variantEntries.filter(item => item.videoLikely && item.uri).sort((left,right) => {
            const lp=(left.resolution?.width||0)*(left.resolution?.height||0);
            const rp=(right.resolution?.width||0)*(right.resolution?.height||0);
            return rp-lp || right.bandwidth-left.bandwidth;
        });
        if (!variants.length) return { eligible: false, reasonCode: 'no-video-variant' };

        let verifiedVideoVariantCount=0;
        for (const variant of variants.slice(0,6)) {
            try {
                const child=await this.fetchLocalHlsManifest(variant.uri);
                if (child.hasEncryption) return { eligible:false,reasonCode:'encrypted-or-protected' };
                if (isCompleteVodPlaylist(child)) verifiedVideoVariantCount+=1;
            } catch {}
        }
        if (!verifiedVideoVariantCount) return { eligible:false,reasonCode:'live-or-incomplete' };

        const audioSources=root.audioRenditions.filter(item=>item.uri)
            .sort((left,right)=>Number(right.isDefault)-Number(left.isDefault)).slice(0,3);
        let verifiedAudioRenditionCount=0;
        for (const audio of audioSources) {
            try {
                const child=await this.fetchLocalHlsManifest(audio.uri);
                if (child.hasEncryption) return { eligible:false,reasonCode:'encrypted-or-protected' };
                if (isCompleteVodPlaylist(child)) verifiedAudioRenditionCount+=1;
            } catch {}
        }
        if (audioSources.length && !verifiedAudioRenditionCount) {
            return { eligible:false,reasonCode:'audio-rendition-incomplete' };
        }
        return {
            eligible:true,kind:'hls-master-vod',reasonCode:'verified-master-with-vod-variants',
            manifest:{
                isCompleteVodMedia:false,hasVideoVariant:true,hasSeparateAudio:audioSources.length>0,
                variantCount:root.variantEntries.length,verifiedVideoVariantCount,verifiedAudioRenditionCount
            }
        };
    }

    async inspectDownloadSources(streams = []) {
        if (!Array.isArray(streams)) return [];
        const inspected=[];
        let hlsInspections=0;
        for (const stream of streams.slice(0,12)) {
            if (!stream || typeof stream.id!=='string' || typeof stream.url!=='string') continue;
            const status=Number(stream.status||0);
            const base={
                id:stream.id,title:String(stream.pageTitle||'').slice(0,100),
                mimeType:String(stream.mimeType||'').slice(0,160),status,
                timestamp:Number(stream.timestamp||stream.lastNotifiedAt||0)
            };
            if (status && (status<200 || status>=400)) {
                inspected.push({...base,eligible:false,reasonCode:'http-response-not-usable'}); continue;
            }
            const classification=classifyMediaResource(stream.url,stream.mimeType||'',stream.resourceType||'',stream.responseHeaders||{});
            if (!classification || ['segment','dash'].includes(classification.type) ||
                String(stream.mimeType||'').toLowerCase().startsWith('audio/')) {
                inspected.push({...base,eligible:false,reasonCode:'not-a-video-source'}); continue;
            }
            if (classification.type==='hls') {
                if (hlsInspections>=8) {
                    inspected.push({...base,eligible:false,reasonCode:'analysis-cap-reached'}); continue;
                }
                hlsInspections+=1;
                try { inspected.push({...base,...await this.inspectHlsSource(stream)}); }
                catch { inspected.push({...base,eligible:false,reasonCode:'playlist-unavailable'}); }
                continue;
            }
            if (extensionForDirect(stream.url,stream.mimeType||'',stream.responseHeaders||{})) {
                inspected.push({...base,eligible:true,kind:'direct-video',reasonCode:'direct-video-response'});
            } else inspected.push({...base,eligible:false,reasonCode:'unsupported-format'});
        }
        return inspected;
    }

    async startDownload({ stream, title } = {}) {
        if (this.jobs.size >= this.maxConcurrent) {
            throw new Error('Deux téléchargements sont déjà en cours. Attendez qu’un se termine.');
        }
        if (!stream || typeof stream.url !== 'string') throw new Error('Aucun flux vidéo valide n’a été détecté.');
        const url = normalizeHttpUrl(stream.url);
        if (!url) throw new Error('Seules les sources vidéo HTTP ou HTTPS peuvent être téléchargées.');
        const classification = classifyMediaResource(url, stream.mimeType || '', stream.resourceType || '', stream.responseHeaders || {});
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
        if (kind === 'file' && !extensionForDirect(url, stream.mimeType || '', stream.responseHeaders || {})) {
            throw new Error('Format vidéo direct non pris en charge. Formats acceptés : MP4, M4V, WebM, MOV, MKV, TS et AVI.');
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
                headers: stream.headers && typeof stream.headers === 'object' ? stream.headers : {},
                responseHeaders: stream.responseHeaders && typeof stream.responseHeaders === 'object' ? stream.responseHeaders : {}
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
                size: job.downloadedBytes, completedAt: Date.now(),
                metadata: null, posterFile: '', backdropFile: '', state: 'completed'
            };
            this.records.set(job.id, record);
            await this.saveIndex();
            job.state = 'completed';
            this.notify({
                id: job.id, title: job.title, kind: job.kind, state: 'completed',
                downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
            });
            if (job.metadata) this.scheduleMetadataUpdate(job.id, job.metadata);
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
        const extension = extensionForDirect(job.stream.url, response.headers.get('content-type') || job.stream.mimeType, job.stream.responseHeaders);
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
        let nextProgressAt = job.downloadedBytes + OFFLINE_PROGRESS_INTERVAL_BYTES;
        const meter = new Transform({
            readableHighWaterMark: OFFLINE_STREAM_HIGH_WATER_MARK,
            writableHighWaterMark: OFFLINE_STREAM_HIGH_WATER_MARK,
            transform: (chunk, _encoding, callback) => {
                fileBytes += chunk.length;
                if (job.downloadedBytes + chunk.length > this.maxBytes) {
                    callback(new Error('La limite de stockage de 20 Go est atteinte.'));
                    return;
                }
                job.downloadedBytes += chunk.length;
                if (job.downloadedBytes >= nextProgressAt) {
                    nextProgressAt = job.downloadedBytes + OFFLINE_PROGRESS_INTERVAL_BYTES;
                    this.notify({
                        id: job.id, title: job.title, kind: job.kind, state: 'downloading',
                        downloadedBytes: job.downloadedBytes, totalBytes: job.totalBytes
                    });
                }
                callback(null, chunk);
            }
        });
        await pipeline(
            Readable.fromWeb(response.body, { highWaterMark: OFFLINE_STREAM_HIGH_WATER_MARK }),
            meter,
            createWriteStream(filePath, {
                flags: 'wx',
                mode: 0o600,
                highWaterMark: OFFLINE_STREAM_HIGH_WATER_MARK
            }),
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
        if (job.external && job.cancelExternal) {
            try { job.cancelExternal(); } catch {}
            return { success: true };
        }
        job.controller?.abort();
        return { success: true };
    }

    async deleteDownload(id) {
        const job = this.jobs.get(id);
        if (job) {
            if (job.external && job.cancelExternal) { try { job.cancelExternal(); } catch {} }
            else job.controller?.abort();
            return { success: false, reason: 'downloading' };
        }
        const record = this.records.get(id);
        if (!record) return { success: false, reason: 'not-found' };
        await fs.rm(path.join(this.rootPath, id), { recursive: true, force: true });
        this.records.delete(id);
        await this.saveIndex();
        return { success: true };
    }

    getCoverUrl(id, kind = 'poster') {
        const record = this.records.get(id);
        const fileName = kind === 'backdrop' ? record?.backdropFile : record?.posterFile;
        if (!record || !fileName) return '';
        return 'http://127.0.0.1:' + this.port + '/cover/' + record.id + '/' + kind;
    }

    getPlaybackUrl(id) {
        const record = this.records.get(id);
        if (!record || record.state !== 'completed') throw new Error('Ce téléchargement n’est pas disponible hors ligne.');
        return 'http://127.0.0.1:' + this.port + '/offline/' + record.id + '/' + encodeURIComponent(record.entryName);
    }

    async serveLocalCover(id, kind, request, response) {
        const record = this.records.get(id);
        if (!record || record.state !== 'completed' || !['poster', 'backdrop'].includes(kind)) {
            response.writeHead(404).end();
            return;
        }
        const fileName = kind === 'poster' ? record.posterFile : record.backdropFile;
        if (!safeCoverFileName(fileName)) {
            response.writeHead(404).end();
            return;
        }
        const directory = path.join(this.rootPath, record.id);
        const filePath = path.join(directory, fileName);
        try {
            const realDirectory = await fs.realpath(directory);
            const realFile = await fs.realpath(filePath);
            if (!realFile.startsWith(realDirectory + path.sep)) {
                response.writeHead(403).end();
                return;
            }
            const stat = await fs.stat(realFile);
            if (!stat.isFile() || stat.size > 6 * 1024 * 1024) {
                response.writeHead(404).end();
                return;
            }
            const extension = path.extname(realFile).toLowerCase();
            const contentType = ({ '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif' })[extension];
            if (!contentType) {
                response.writeHead(415).end();
                return;
            }
            response.writeHead(200, {
                'content-type': contentType,
                'content-length': String(stat.size),
                'cache-control': 'public, max-age=604800, immutable',
                'x-content-type-options': 'nosniff'
            });
            if (request.method === 'HEAD') {
                response.end();
                return;
            }
            const readStream = createReadStream(realFile);
            readStream.on('error', () => response.destroy());
            readStream.pipe(response);
        } catch {
            if (!response.headersSent) response.writeHead(404).end();
            else response.destroy();
        }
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
        if (parts.length === 3 && parts[0] === 'cover') {
            return this.serveLocalCover(parts[1], parts[2], request, response);
        }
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
        for (const job of this.jobs.values()) {
            if (job.external && job.cancelExternal) { try { job.cancelExternal(); } catch {} }
            job.controller?.abort();
        }
        while (this.metadataTasks.size) {
            await Promise.allSettled(Array.from(this.metadataTasks));
        }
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
    MAX_SESSION_TTL_MS,
    OFFLINE_STREAM_HIGH_WATER_MARK,
    OFFLINE_PROGRESS_INTERVAL_BYTES
};
