'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const ENGINES = new Set(['mpv', 'browser']);
const FAILURE_CATEGORIES = new Set([
    'format', 'decoder', 'unsupported', 'network', 'server', 'proxy',
    'authentication', 'crash', 'cancelled', 'unknown'
]);
const MAX_PROFILES = 250;
const PROFILE_VERSION = 1;

const BROWSER_EXTENSIONS = new Set([
    'mp4', 'm4v', 'webm', 'ogv', 'mp3', 'm4a', 'aac', 'oga', 'ogg', 'wav'
]);
const PROXY_COMPATIBLE_HEADERS = new Set(['origin', 'referer', 'user-agent']);
const MPV_PREFERRED_EXTENSIONS = new Set([
    'mkv', 'avi', 'flv', 'ts', 'm2ts', 'mts', 'vob', 'mpeg', 'mpg',
    'wmv', 'asf', 'ac3', 'dts', 'mka'
]);

function getExtension(url) {
    const pathname = url.pathname.toLowerCase();
    const match = pathname.match(/\.([a-z0-9]{1,8})$/);
    return match ? match[1] : '';
}

function classifyMedia(url, mimeType = '') {
    const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
    const extension = getExtension(url);

    if (extension === 'm3u8' || mime.includes('mpegurl')) return 'hls';
    if (extension === 'mpd' || mime === 'application/dash+xml') return 'dash';
    if (['ts', 'm2ts', 'mts'].includes(extension) || mime === 'video/mp2t') return 'transport';
    if (mime.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'oga', 'ogg', 'wav', 'ac3', 'dts'].includes(extension)) return 'audio';
    if (mime.startsWith('video/') || BROWSER_EXTENSIONS.has(extension) || MPV_PREFERRED_EXTENSIONS.has(extension)) return 'video';
    return 'unknown';
}

function hasCustomHeaders(headers = {}) {
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return false;
    return Object.entries(headers).some(([name, value]) => {
        const key = String(name).toLowerCase();
        return ['origin', 'referer', 'user-agent', 'authorization'].includes(key) &&
            typeof value === 'string' && value.trim().length > 0;
    });
}

function classifyFailure(error) {
    const code = String(error?.code || error?.errorCode || '').toLowerCase();
    const message = String(error?.message || error?.text || error || '').toLowerCase();
    const value = code + ' ' + message;

    if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|authentication|cookie|token/.test(value)) return 'authentication';
    if (/\b404\b|\b429\b|\b5\d\d\b|http.{0,16}(4\d\d|5\d\d)|status\s*(404|429|5\d\d)/.test(value)) return 'server';
    if (/err_name_not_resolved|dns|timed?\s*out|timeout|connection\s*(refused|reset|closed)|network|econn|enotfound|tls|certificate/.test(value)) {
        return 'network';
    }
    if (/unsupported|not supported|no decoder|decoder|codec|demux|invalid data|unknown format|could not find codec|failed to open.*stream|media_err_src_not_supported/.test(value)) {
        return 'format';
    }
    if (/crash|crashed|render-process-gone|child process.*gone|segmentation fault|enoent|spawn|no such file or directory/.test(value)) return 'crash';
    if (/abort|cancelled|canceled|user stopped/.test(value)) return 'cancelled';
    return 'unknown';
}

function safeCounter(value) {
    return Number.isInteger(value) && value >= 0 ? Math.min(value, 1000000) : 0;
}

class MediaAiEngine {
    constructor({ storagePath, clock = () => Date.now() } = {}) {
        if (typeof storagePath !== 'string' || !storagePath.trim()) {
            throw new TypeError('Un chemin de stockage local est requis pour le moteur média IA.');
        }
        this.storagePath = storagePath;
        this.clock = clock;
        this.profiles = new Map();
        this.initialized = false;
        this.writeQueue = Promise.resolve();
    }

    async initialize() {
        if (this.initialized) return this.getStatus();
        try {
            const raw = await fs.readFile(this.storagePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed?.version === PROFILE_VERSION && parsed.profiles && typeof parsed.profiles === 'object') {
                for (const [key, value] of Object.entries(parsed.profiles).slice(-MAX_PROFILES)) {
                    if (!/^[a-f0-9]{64}$/.test(key) || !value || typeof value !== 'object') continue;
                    this.profiles.set(key, {
                        mpv: {
                            attempts: safeCounter(value.mpv?.attempts),
                            successes: safeCounter(value.mpv?.successes),
                            failures: safeCounter(value.mpv?.failures),
                            averageStartupMs: Number.isFinite(value.mpv?.averageStartupMs) ? Math.max(0, Math.min(value.mpv.averageStartupMs, 120000)) : null
                        },
                        browser: {
                            attempts: safeCounter(value.browser?.attempts),
                            successes: safeCounter(value.browser?.successes),
                            failures: safeCounter(value.browser?.failures),
                            averageStartupMs: Number.isFinite(value.browser?.averageStartupMs) ? Math.max(0, Math.min(value.browser.averageStartupMs, 120000)) : null
                        }
                    });
                }
            }
        } catch (error) {
            if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
                throw new Error('Le profil local du moteur média IA est illisible.', { cause: error });
            }
        }
        this.initialized = true;
        return this.getStatus();
    }

    assertInitialized() {
        if (!this.initialized) throw new Error('Le moteur média IA n’est pas initialisé.');
    }

    makeProfileKey(url, mediaKind, extension, customHeaders) {
        return crypto.createHash('sha256')
            .update([url.origin.toLowerCase(), mediaKind, extension, customHeaders ? 'headers' : 'plain'].join('|'))
            .digest('hex');
    }

    getProfile(key) {
        return this.profiles.get(key) || {
            mpv: { attempts: 0, successes: 0, failures: 0, averageStartupMs: null },
            browser: { attempts: 0, successes: 0, failures: 0, averageStartupMs: null }
        };
    }

    getLearnedPreference(profile, availableEngines) {
        if (!availableEngines.includes('mpv') || !availableEngines.includes('browser')) return null;
        const mpv = profile.mpv;
        const browser = profile.browser;
        if (mpv.attempts < 3 || browser.attempts < 3) return null;
        const mpvRate = mpv.successes / mpv.attempts;
        const browserRate = browser.successes / browser.attempts;
        if (Math.abs(mpvRate - browserRate) >= 0.25) {
            return mpvRate > browserRate ? 'mpv' : 'browser';
        }
        if (mpv.successes >= 3 && browser.successes >= 3 &&
            Number.isFinite(mpv.averageStartupMs) && Number.isFinite(browser.averageStartupMs)) {
            const fastest = mpv.averageStartupMs < browser.averageStartupMs ? 'mpv' : 'browser';
            const fastTime = profile[fastest].averageStartupMs;
            const slowTime = profile[fastest === 'mpv' ? 'browser' : 'mpv'].averageStartupMs;
            if (fastTime > 0 && slowTime / fastTime >= 1.3) return fastest;
        }
        return null;
    }

    planPlayback({ url: value, mimeType = '', resourceType = '', headers = {} } = {}) {
        this.assertInitialized();
        let url;
        try {
            url = new URL(value);
        } catch {
            throw new Error('L’adresse du flux vidéo est invalide.');
        }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
            throw new Error('Le moteur média IA accepte uniquement les URL HTTP ou HTTPS publiques.');
        }

        const extension = getExtension(url);
        const mediaKind = classifyMedia(url, mimeType);
        const customHeaders = hasCustomHeaders(headers);
        const proxyHeadersRequired = customHeaders && Object.entries(headers).every(([name, value]) =>
            PROXY_COMPATIBLE_HEADERS.has(String(name).toLowerCase()) &&
            typeof value === 'string' && value.trim().length > 0
        );
        const unsupportedHeadersRequired = customHeaders && !proxyHeadersRequired;
        const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
        const browserMimeSupported = [
            'video/mp4', 'video/webm', 'video/ogg',
            'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav'
        ].includes(mime);
        const browserSupported = (!customHeaders || proxyHeadersRequired) && (
            mediaKind === 'hls' ||
            browserMimeSupported ||
            (mediaKind === 'audio' && BROWSER_EXTENSIONS.has(extension)) ||
            (mediaKind === 'video' && BROWSER_EXTENSIONS.has(extension))
        );

        let primaryEngine = 'mpv';
        let reason = 'mpv-default';
        if (browserSupported && mediaKind === 'hls') {
            primaryEngine = 'browser';
            reason = 'hls-browser-first';
        } else if (browserSupported && (BROWSER_EXTENSIONS.has(extension) || browserMimeSupported)) {
            primaryEngine = 'browser';
            reason = browserMimeSupported && !extension ? 'browser-compatible-mime' : 'browser-compatible-format';
        } else if (MPV_PREFERRED_EXTENSIONS.has(extension) || mediaKind === 'transport' || mediaKind === 'dash' || mediaKind === 'unknown') {
            primaryEngine = 'mpv';
            reason = 'native-decoder-or-transport-required';
        }
        if (unsupportedHeadersRequired) {
            primaryEngine = 'mpv';
            reason = 'unsupported-http-headers-required';
        }

        const fallbackEngine = browserSupported ? (primaryEngine === 'mpv' ? 'browser' : 'mpv') : (primaryEngine === 'browser' ? 'mpv' : null);
        const profileKey = this.makeProfileKey(url, mediaKind, extension, customHeaders);
        const profile = this.getProfile(profileKey);
        const availableEngines = fallbackEngine ? [primaryEngine, fallbackEngine] : [primaryEngine];
        const learnedPreference = this.getLearnedPreference(profile, availableEngines);
        if (learnedPreference && !customHeaders) {
            primaryEngine = learnedPreference;
            reason = 'learned-local-success-rate';
        }

        return Object.freeze({
            policyVersion: PROFILE_VERSION,
            primaryEngine,
            fallbackEngine: fallbackEngine && fallbackEngine !== primaryEngine ? fallbackEngine : null,
            mediaKind,
            extension,
            reason,
            profileKey,
            canFallback: Boolean(fallbackEngine),
            customHeadersRequired: unsupportedHeadersRequired,
            proxyHeadersRequired,
            learnedPreference,
            localSamples: profile.mpv.attempts + profile.browser.attempts
        });
    }

    planDownloadSources(candidates = []) {
        this.assertInitialized();
        if (!Array.isArray(candidates)) {
            throw new TypeError('La liste des sources à analyser doit être un tableau.');
        }

        const now = this.clock();
        const ranked = candidates
            .filter(candidate => candidate && typeof candidate.id === 'string' && candidate.id.length <= 64)
            .map(candidate => {
                const status = Number(candidate.status || 0);
                const manifest = candidate.manifest && typeof candidate.manifest === 'object' ? candidate.manifest : {};
                const kind = String(candidate.kind || '');
                let score = -1000;
                let reasonCode = String(candidate.reasonCode || 'source-not-verified');
                let message = 'Source écartée : le flux n’a pas été vérifié comme vidéo complète.';
                let strategy = null;

                if (candidate.eligible === true && (!status || (status >= 200 && status < 400))) {
                    if (kind === 'hls-master-vod' && manifest.hasVideoVariant === true) {
                        score = 150;
                        if (manifest.hasSeparateAudio === true) {
                            score += 8;
                            reasonCode = 'hls-master-vod-audio';
                            message = 'La playlist principale HLS a été retenue ; ses variantes vidéo et sa piste audio séparée seront réunies.';
                        } else {
                            reasonCode = 'hls-master-vod';
                            message = 'La playlist principale HLS a été retenue ; le fichier final sera contrôlé pour vérifier la présence du son et de l’image.';
                        }
                        strategy = 'n-m3u8dl-re';
                    } else if (kind === 'hls-media-vod' && manifest.isCompleteVodMedia === true) {
                        score = 140;
                        reasonCode = 'hls-media-vod';
                        message = 'Une playlist HLS VOD complète a été vérifiée.';
                        strategy = 'n-m3u8dl-re';
                    } else if (kind === 'direct-video') {
                        score = 180;
                        reasonCode = 'direct-video';
                        message = 'Le fichier vidéo direct a été retenu en priorité ; aucun assemblage HLS n’est nécessaire.';
                        strategy = 'direct-file';
                    }
                }

                if (score > -1000) {
                    if (status >= 200 && status < 300) score += 8;
                    const observedAt = Number(candidate.timestamp || candidate.lastSeenAt || 0);
                    if (observedAt > 0) {
                        const ageMs = Math.max(0, now - observedAt);
                        score += Math.max(0, 6 - Math.floor(ageMs / 30000));
                    }
                }

                return {
                    id: candidate.id,
                    title: String(candidate.title || '').slice(0, 100),
                    kind,
                    eligible: score > -1000,
                    score,
                    reasonCode,
                    message,
                    strategy,
                    manifest: {
                        hasSeparateAudio: manifest.hasSeparateAudio === true,
                        variantCount: Number(manifest.variantCount || 0),
                        verifiedVideoVariantCount: Number(manifest.verifiedVideoVariantCount || 0),
                        verifiedAudioRenditionCount: Number(manifest.verifiedAudioRenditionCount || 0),
                        isCompleteVodMedia: manifest.isCompleteVodMedia === true
                    }
                };
            })
            .sort((left, right) => right.score - left.score);

        const recommended = ranked.find(candidate => candidate.eligible) || null;
        return {
            policyVersion: PROFILE_VERSION,
            mode: 'local-download-source-ranking',
            strategy: recommended?.strategy || null,
            recommendedCandidateId: recommended?.id || null,
            recommendation: recommended ? {
                kind: recommended.kind,
                reasonCode: recommended.reasonCode,
                message: recommended.message,
                score: recommended.score
            } : null,
            eligibleCount: ranked.filter(candidate => candidate.eligible).length,
            candidates: ranked
        };
    }

    shouldFallback({ plan, fromEngine, failureCategory, fallbackAttempted = false } = {}) {
        this.assertInitialized();
        if (!plan || !plan.canFallback || fallbackAttempted || !ENGINES.has(fromEngine)) return false;
        if (!ENGINES.has(plan.fallbackEngine) || plan.fallbackEngine === fromEngine) return false;
        if (plan.customHeadersRequired) return false;
        const category = FAILURE_CATEGORIES.has(failureCategory) ? failureCategory : 'unknown';
        return ['format', 'decoder', 'unsupported', 'crash', 'proxy'].includes(category);
    }

    async recordOutcome({ plan, engine, success, failureCategory = 'unknown', startupMs } = {}) {
        this.assertInitialized();
        if (!plan || !/^[a-f0-9]{64}$/.test(plan.profileKey || '') || !ENGINES.has(engine) || typeof success !== 'boolean') {
            throw new Error('Résultat de lecture invalide pour le moteur média IA.');
        }
        const category = FAILURE_CATEGORIES.has(failureCategory) ? failureCategory : 'unknown';
        const profile = this.getProfile(plan.profileKey);
        profile[engine].attempts = Math.min(profile[engine].attempts + 1, 1000000);
        if (success) {
            profile[engine].successes = Math.min(profile[engine].successes + 1, 1000000);
            if (Number.isFinite(startupMs)) {
                const sample = Math.max(0, Math.min(startupMs, 120000));
                profile[engine].averageStartupMs = Number.isFinite(profile[engine].averageStartupMs)
                    ? (profile[engine].averageStartupMs * 0.7) + (sample * 0.3)
                    : sample;
            }
        } else {
            profile[engine].failures = Math.min(profile[engine].failures + 1, 1000000);
        }
        this.profiles.delete(plan.profileKey);
        this.profiles.set(plan.profileKey, profile);
        while (this.profiles.size > MAX_PROFILES) this.profiles.delete(this.profiles.keys().next().value);
        await this.persist();
        return this.getStatus();
    }

    persist() {
        const payload = {
            version: PROFILE_VERSION,
            profiles: Object.fromEntries(this.profiles)
        };
        this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
            await fs.mkdir(path.dirname(this.storagePath), { recursive: true });
            const temporaryPath = this.storagePath + '.tmp';
            await fs.writeFile(temporaryPath, JSON.stringify(payload), { mode: 0o600 });
            await fs.rename(temporaryPath, this.storagePath);
        });
        return this.writeQueue;
    }

    getStatus() {
        let samples = 0;
        for (const profile of this.profiles.values()) {
            samples += profile.mpv.attempts + profile.browser.attempts;
        }
        return {
            enabled: true,
            mode: 'local-adaptive-policy',
            profiles: this.profiles.size,
            samples,
            privacy: 'Les URL complètes, paramètres, cookies et en-têtes ne sont jamais enregistrés.'
        };
    }
}

module.exports = {
    MediaAiEngine,
    classifyFailure,
    classifyMedia,
    getExtension,
    hasCustomHeaders
};
