const { FrameManager } = require('./frame-manager.cjs');
const { RequestTracker } = require('./request-tracker.cjs');
const { MediaDetector } = require('./media-detector.cjs');

const DOWNLOADABLE_TYPES = new Set(['hls', 'mp4', 'm4v', 'webm', 'mov', 'mkv']);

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
        this.attached = false;
        this.ownsDebugger = false;
        this.handleMessage = (_event, method, params, sessionId) => {
            this.handleProtocolMessage(method, params, sessionId);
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
            this.frames.update(params.frame, {
                rootSession: !sessionId,
                fallbackPageUrl: this.webContents.getURL()
            });
            return;
        }

        if (method === 'Network.requestWillBeSent') {
            const fallbackPageUrl = this.webContents.getURL();
            const pageUrl = this.frames.getPageUrl(params.frameId, fallbackPageUrl);
            this.requests.recordRequest({ ...params, trackerKey: `${sessionId || 'root'}:${params.requestId}` }, pageUrl);
            return;
        }

        if (method === 'Network.responseReceived') {
            const entry = this.requests.recordResponse({
                ...params,
                trackerKey: `${sessionId || 'root'}:${params.requestId}`
            });
            const candidate = this.requests.classify(entry);
            if (entry?.blockedReason && isDownloadableMedia(candidate)) {
                this.detector.consider(entry, candidate);
            } else if (
                entry &&
                Number(entry.status) >= 200 &&
                Number(entry.status) < 400 &&
                isDownloadableMedia(candidate)
            ) {
                // À la manière d'un gestionnaire de téléchargement intégré :
                // remonter les réponses vidéo réellement servies, même non bloquées.
                this.detector.offer(entry, candidate);
            }
            return;
        }

        if (method === 'Network.loadingFailed') {
            const entry = this.requests.markLoadingFailed({
                ...params,
                trackerKey: `${sessionId || 'root'}:${params.requestId}`
            });
            const candidate = this.requests.classify(entry);
            if (entry && params.blockedReason && isDownloadableMedia(candidate)) {
                this.detector.consider(entry, candidate);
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
            blockedReason: 'popup-requested',
            headers: {}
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
    }
}

module.exports = { DevtoolsMonitor, isDownloadableMedia };
