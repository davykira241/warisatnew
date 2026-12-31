const { FrameManager } = require('./frame-manager.cjs');
const { RequestTracker } = require('./request-tracker.cjs');
const { MediaDetector } = require('./media-detector.cjs');

const DOWNLOADABLE_TYPES = new Set(['hls', 'mp4', 'm4v', 'webm', 'mov', 'mkv', 'mpeg-ts']);
const HLS_CONTEXT_TTL_MS = 30 * 60 * 1000;

function isLikelyHlsSegment(entry) {
    if (!entry?.url) return false;
    try {
        const url = new URL(entry.url);
        const leaf = url.pathname.split('/').filter(Boolean).pop() || '';
        const segmentName = /^(?:(?:segment|seg|chunk|part|frag|fragment|filesequence)[-_]?)\\d+(?:[-_.][a-z0-9]+)*\\.ts$/i;
        const numberedSegment = /^\\d{4,}\\.ts$/i;
        const segmentDirectory = /(?:^|\\/)(?:segments?|chunks?|fragments?)(?:\\/|$)/i.test(url.pathname);
        const segmentParameter = /(?:[?&])(?:segment|seg|chunk|part)=\\d+(?:&|$)/i.test(url.search);
        return segmentName.test(leaf) || numberedSegment.test(leaf) || segmentDirectory || segmentParameter;
    } catch {
        return false;
    }
}

function isDownloadableMedia(candidate) {
    return Boolean(candidate && DOWNLOADABLE_TYPES.has(candidate.type));
}

class DevtoolsMonitor {
    constructor(webContents, { onMediaDetected = () => {}, onError = () => {} } = {}) {
        this.webContents = webContents;
        this.onError = onError;
        this.frames = new FrameManager();
        this.requests = new RequestTracker();
        this.detector = new MediaDetector({ onDetected: onMediaDetected });
        this.hlsContexts = new Map();
        this.attached = false;
        this.ownsDebugger = false;
        this.handleMessage = (_event, method, params, sessionId) => {
            const result = this.handleProtocolMessage(method, params, sessionId);
            if (result && typeof result.catch === 'function') result.catch(this.onError);
        };
        this.handleDetach = () => this.detach();
    }

    async attach() {
        if (this.attached || this.webContents.isDestroyed()) return;
        const debuggerApi = this.webContents.debugger;
        try {
            if (debuggerApi.isAttached()) {
                this.onError(new Error('Le canal CDP est déjà utilisé.'));
                return;
            }
            debuggerApi.attach('1.3');
            this.attached = true;
            this.ownsDebugger = true;
            debuggerApi.on('message', this.handleMessage);
            debuggerApi.on('detach', this.handleDetach);
            await debuggerApi.sendCommand('Network.enable');
            await debuggerApi.sendCommand('Page.enable');
            await this.enableChildTargets();
            const tree = await debuggerApi.sendCommand('Page.getFrameTree');
            this.addFrameTree(tree.frameTree);
        } catch (error) {
            this.onError(error);
            this.detach();
        }
    }

    async enableChildTargets(sessionId) {
        try {
            await this.webContents.debugger.sendCommand(
                'Target.setAutoAttach',
                { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
                sessionId
            );
        } catch (error) {
            this.onError(error);
        }
    }

    addFrameTree(tree, rootSession = true) {
        if (!tree) return;
        this.frames.update(tree.frame, { rootSession, fallbackPageUrl: this.webContents.getURL() });
        for (const child of tree.childFrames || []) this.addFrameTree(child, false);
    }

    collectFrames() {
        const root = this.webContents.mainFrame;
        if (!root) return [];
        if (Array.isArray(root.framesInSubtree)) return root.framesInSubtree;
        const frames = [];
        const queue = [root];
        const seen = new Set();
        while (queue.length) {
            const frame = queue.shift();
            if (!frame || seen.has(frame)) continue;
            seen.add(frame);
            frames.push(frame);
            for (const child of frame.frames || []) queue.push(child);
        }
        return frames;
    }

    async resolveFrameTitle(frameUrl, pageUrl) {
        try {
            const frames = this.collectFrames();
            const candidates = [frameUrl, pageUrl, this.webContents.getURL()].filter(Boolean);
            let frame = frameUrl ? frames.find(item => item.url === frameUrl) : null;
            if (!frame && frameUrl) {
                try {
                    const targetOrigin = new URL(frameUrl).origin;
                    frame = frames.filter(item => {
                        try { return new URL(item.url).origin === targetOrigin; } catch { return false; }
                    }).at(-1) || null;
                } catch {}
            }
            if (!frame) {
                for (const candidateUrl of candidates.slice(1)) {
                    frame = frames.find(item => item.url === candidateUrl);
                    if (frame) break;
                }
            }
            if (frame && !frame.isDestroyed?.()) {
                const value = await frame.executeJavaScript(`(() => {
                    const text = element => String(element?.content || element?.textContent || element?.getAttribute?.('aria-label') || element?.getAttribute?.('data-title') || '').trim();
                    const candidates = [
                        text(document.querySelector('meta[property="og:title"]')),
                        text(document.querySelector('meta[name="twitter:title"]')),
                        text(document.querySelector('[itemprop="name"]')),
                        text(document.querySelector('h1')),
                        text(document.querySelector('.movie-title, .film-title, .video-title, .episode-title, [data-title]')),
                        text(document.querySelector('video[aria-label]')),
                        String(document.title || '').trim()
                    ];
                    return candidates.find(candidate => candidate && candidate.length <= 256) || '';
                })()`);
                const title = String(value || '').trim().slice(0, 256);
                if (title) return title;
            }
        } catch {}
        return '';
    }

    hlsContextKey(entry) {
        return String(entry?.frameId || entry?.pageUrl || '');
    }

    rememberHlsContext(entry) {
        const key = this.hlsContextKey(entry);
        if (key) this.hlsContexts.set(key, Date.now());
    }

    isHlsSegment(entry) {
        const key = this.hlsContextKey(entry);
        if (!key) return false;
        const seenAt = this.hlsContexts.get(key);
        if (!seenAt) return false;
        if (Date.now() - seenAt > HLS_CONTEXT_TTL_MS) {
            this.hlsContexts.delete(key);
            return false;
        }
        return true;
    }

    async offerMedia(entry, candidate) {
        try {
            const pageTitle = await this.resolveFrameTitle(entry.frameUrl, entry.pageUrl);
            if (pageTitle) entry.pageTitle = pageTitle;
            return this.detector.offer(entry, candidate);
        } catch (error) {
            this.onError(error);
            return this.detector.offer(entry, candidate);
        }
    }

    handleProtocolMessage(method, params = {}, sessionId) {
        if (method === 'Target.attachedToTarget') {
            const childSessionId = params.sessionId;
            if (childSessionId) {
                void this.webContents.debugger.sendCommand('Network.enable', {}, childSessionId)
                    .catch(this.onError);
                void this.webContents.debugger.sendCommand('Page.enable', {}, childSessionId)
                    .catch(this.onError);
                void this.enableChildTargets(childSessionId);
            }
            return;
        }

        if (method === 'Page.frameNavigated') {
            if (!params.frame.parentId) this.hlsContexts.delete(String(params.frame.id || ''));
            this.frames.update(params.frame, {
                rootSession: !sessionId,
                fallbackPageUrl: this.webContents.getURL()
            });
            return;
        }

        if (method === 'Network.requestWillBeSent') {
            const fallbackPageUrl = this.webContents.getURL();
            const pageUrl = this.frames.getPageUrl(params.frameId, fallbackPageUrl);
            const frameUrl = this.frames.getFrameUrl(params.frameId, pageUrl);
            this.requests.recordRequest(
                { ...params, trackerKey: `${sessionId || 'root'}:${params.requestId}`, frameKey: `${sessionId || 'root'}:${params.frameId || ''}` },
                pageUrl,
                frameUrl
            );
            return;
        }

        if (method === 'Network.responseReceived') {
            const entry = this.requests.recordResponse({
                ...params,
                trackerKey: `${sessionId || 'root'}:${params.requestId}`
            });
            const candidate = this.requests.classify(entry);
            if (candidate?.type === 'hls') this.rememberHlsContext(entry);
            if (candidate?.type === 'mpeg-ts' && this.isHlsSegment(entry) && isLikelyHlsSegment(entry)) return;
            if (entry?.blockedReason && isDownloadableMedia(candidate)) {
                return this.offerMedia(entry, candidate);
            }
            if (
                entry &&
                Number(entry.status) >= 200 &&
                Number(entry.status) < 400 &&
                isDownloadableMedia(candidate)
            ) {
                return this.offerMedia(entry, candidate);
            }
            return;
        }

        if (method === 'Network.loadingFailed') {
            const entry = this.requests.markLoadingFailed({
                ...params,
                trackerKey: `${sessionId || 'root'}:${params.requestId}`
            });
            const candidate = this.requests.classify(entry);
            if (candidate?.type === 'hls') this.rememberHlsContext(entry);
            if (candidate?.type === 'mpeg-ts' && this.isHlsSegment(entry)) return;
            if (entry && params.blockedReason && isDownloadableMedia(candidate)) {
                return this.detector.consider(entry, candidate);
            }
        }
    }

    offerPopup(value) {
        const candidate = this.requests.classify({
            url: value,
            mimeType: '',
            resourceType: ''
        });
        if (!isDownloadableMedia(candidate)) return null;
        return this.detector.offer({
            url: value,
            pageUrl: this.webContents.getURL(),
            frameUrl: this.webContents.getURL(),
            blockedReason: 'popup-requested',
            headers: {},
            responseHeaders: {}
        }, candidate);
    }

    detach() {
        if (!this.attached) return;
        this.attached = false;
        const debuggerApi = this.webContents.debugger;
        debuggerApi.removeListener('message', this.handleMessage);
        debuggerApi.removeListener('detach', this.handleDetach);
        if (this.ownsDebugger && debuggerApi.isAttached()) {
            try {
                debuggerApi.detach();
            } catch (error) {
                this.onError(error);
            }
        }
        this.ownsDebugger = false;
        this.requests.clear();
        this.frames.clear();
        this.detector.clear();
        this.hlsContexts.clear();
    }
}

module.exports = { DevtoolsMonitor, isDownloadableMedia, isLikelyHlsSegment };
