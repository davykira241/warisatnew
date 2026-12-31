'use strict';

const { WebContentsView } = require('electron');
const path = require('node:path');
const { normalizeHttpUrl } = require('./security/url-validator.cjs');
const { createDownloadAssistantToken, suggestMediaTitle } = require('./film-download-assistant.cjs');

function isNavigationAbortedError(error) {
    const code = error?.errno ?? error?.code;
    const message = String(error?.message || error || '');
    return code === -3 || code === -20 || code === 'ERR_ABORTED' ||
        code === 'ERR_BLOCKED_BY_CLIENT' || /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(message);
}

const DEFAULT_FILMS_URL = 'https://french-stream.net';

class FilmViewManager {
    constructor({ getWindow, partition, onStateChange = () => {}, onWebContentsCreated = () => {}, onWebContentsDestroyed = () => {}, shouldBlockPopup = () => false, onDirectMediaPopup = () => {}, onDownloadRequested = () => {} }) {
        if (typeof getWindow !== 'function') {
            throw new TypeError('getWindow doit être une fonction.');
        }

        this.getWindow = getWindow;
        this.partition = partition;
        this.onStateChange = onStateChange;
        this.onWebContentsCreated = onWebContentsCreated;
        this.onWebContentsDestroyed = onWebContentsDestroyed;
        this.shouldBlockPopup = shouldBlockPopup;
        this.onDirectMediaPopup = onDirectMediaPopup;
        this.onDownloadRequested = onDownloadRequested;
        this.pendingDownloadRequests = new Map();
        this.downloadTokensByJobId = new Map();
        this.pendingDownloadProgress = new Map();
        this.activeDownloadPrompt = null;
        this.downloadOverlayView = null;
        this.downloadOverlayReady = false;
        this.downloadOverlayExpanded = false;
        this.downloadOverlayLoading = null;
        this.downloadOverlayResizeHandler = null;
        this.downloadAssistantArmed = false;
        this.downloadOverlayCurrentToken = null;
        this.view = null;
        this.loadingPromise = null;
        this.lastBounds = null;
        this.lastError = null;
        this.visible = false;
        this.fullscreenRequestedByFilm = false;
    }

    get webContents() {
        const contents = this.view?.webContents;
        return contents && !contents.isDestroyed() ? contents : null;
    }

    getState(extra = {}) {
        const contents = this.webContents;

        return {
            created: Boolean(contents),
            url: contents?.getURL() || '',
            loading: Boolean(contents?.isLoading()),
            canGoBack: Boolean(contents?.canGoBack()),
            canGoForward: Boolean(contents?.canGoForward()),
            visible: this.visible,
            error: this.lastError,
            ...extra
        };
    }

    emitState(extra = {}) {
        try {
            this.onStateChange(this.getState(extra));
        } catch (error) {
            console.error('Transmission de l’état Films impossible :', error);
        }
    }

    assertWindow() {
        const win = this.getWindow();

        if (!win || win.isDestroyed()) {
            throw new Error('La fenêtre principale de WariSat est indisponible.');
        }

        return win;
    }

    setFilmFullscreen(active) {
        const win = this.getWindow();
        if (!win || win.isDestroyed()) return false;

        if (active) {
            // Ne pas prendre possession du plein écran si l'application y est
            // déjà entrée par son propre bouton ou un autre mécanisme.
            if (!win.isFullScreen()) {
                this.fullscreenRequestedByFilm = true;
                win.setFullScreen(true);
            }
            return true;
        }

        if (this.fullscreenRequestedByFilm) {
            this.fullscreenRequestedByFilm = false;
            if (win.isFullScreen()) win.setFullScreen(false);
        }
        return true;
    }

    handleWindowOpen(contents, details = {}) {
        const targetUrl = normalizeHttpUrl(details.url);
        if (!targetUrl) return { action: 'deny' };

        const sourceUrl = details.referrer?.url || contents.getURL();
        if (this.shouldBlockPopup(targetUrl, sourceUrl)) return { action: 'deny' };

        this.onDirectMediaPopup(targetUrl);
        return { action: 'deny' };
    }

    async ensureDownloadOverlay() {
        const win = this.getWindow();
        if (!win || win.isDestroyed()) return null;
        if (this.downloadOverlayView && !this.downloadOverlayView.webContents.isDestroyed()) {
            return this.downloadOverlayLoading || this.downloadOverlayView;
        }
        if (this.downloadOverlayLoading) return this.downloadOverlayLoading;

        const overlay = new WebContentsView({
            webPreferences: {
                preload: path.join(__dirname, 'film-download-overlay-preload.cjs'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true
            }
        });
        this.downloadOverlayView = overlay;
        this.downloadOverlayReady = false;
        this.downloadOverlayExpanded = false;
        overlay.webContents.setBackgroundColor?.('#00000000');
        win.contentView.addChildView(overlay);
        this.setDownloadOverlayBounds();
        overlay.setVisible(false);

        overlay.webContents.on('did-finish-load', () => {
            if (this.downloadOverlayView !== overlay || overlay.webContents.isDestroyed()) return;
            this.downloadOverlayReady = true;
            this.setDownloadOverlayBounds();
            if (this.activeDownloadPrompt && this.visible) {
                this.sendDownloadAssistantMedia(this.activeDownloadPrompt);
            }
        });

        overlay.webContents.on('render-process-gone', () => {
            if (this.downloadOverlayView === overlay) {
                this.downloadOverlayReady = false;
                overlay.setVisible(false);
            }
        });

        overlay.webContents.on('destroyed', () => {
            if (this.downloadOverlayView === overlay) {
                this.downloadOverlayView = null;
                this.downloadOverlayReady = false;
                this.downloadOverlayLoading = null;
            }
        });

        this.downloadOverlayResizeHandler = () => this.setDownloadOverlayBounds();
        win.on('resize', this.downloadOverlayResizeHandler);

        this.downloadOverlayLoading = overlay.webContents.loadFile(
            path.join(__dirname, 'film-download-overlay.html')
        ).then(() => overlay).catch(error => {
            console.warn('Création de l’assistant flottant impossible :', error.message);
            this.destroyDownloadOverlay();
            return null;
        }).finally(() => {
            this.downloadOverlayLoading = null;
        });
        return this.downloadOverlayLoading;
    }

    setDownloadOverlayBounds() {
        const win = this.getWindow();
        const overlay = this.downloadOverlayView;
        if (!win || win.isDestroyed() || !overlay || overlay.webContents.isDestroyed()) return false;
        const [contentWidth, contentHeight] = win.getContentSize();
        const width = Math.min(316, Math.max(250, contentWidth - 24));
        const height = this.downloadOverlayExpanded ? 285 : 60;
        const x = Math.max(8, contentWidth - width - 14);
        const y = Math.min(Math.max(48, 58), Math.max(8, contentHeight - height - 8));
        overlay.setBounds({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height)
        });
        return true;
    }

    showDownloadAssistant(stream) {
        if (!stream || typeof stream.id !== 'string' || typeof stream.url !== 'string') return false;
        if (!this.downloadAssistantArmed) return false;
        const token = createDownloadAssistantToken();
        const prompt = {
            token,
            streamId: stream.id,
            title: String(stream.title || suggestMediaTitle(stream.url, stream.pageOrigin || '')),
            type: String(stream.type || 'vidéo'),
            createdAt: Date.now()
        };
        this.pendingDownloadRequests.set(token, prompt);
        this.activeDownloadPrompt = prompt;

        for (const [key, value] of this.pendingDownloadRequests) {
            if (Date.now() - value.createdAt > 2 * 60 * 1000) this.pendingDownloadRequests.delete(key);
        }
        void this.ensureDownloadOverlay().then(overlay => {
            if (!overlay || this.activeDownloadPrompt?.token !== token || !this.visible) return;
            this.sendDownloadAssistantMedia(prompt);
        });
        return true;
    }

    async requestDownload(token, title) {
        const prompt = this.pendingDownloadRequests.get(token);
        this.pendingDownloadRequests.delete(token);
        if (!prompt || Date.now() - prompt.createdAt > 2 * 60 * 1000) {
            throw new Error('Ce flux vidéo n’est plus disponible. Relancez la lecture puis réessayez.');
        }
        if (this.activeDownloadPrompt?.token === token) {
            this.activeDownloadPrompt = null;
        }
        if (typeof this.onDownloadRequested !== 'function') {
            throw new Error('Le gestionnaire de téléchargements est indisponible.');
        }
        const chosenTitle = String(title || prompt.title || 'Vidéo WariSat').slice(0, 100);
        const result = await this.onDownloadRequested({
            token: prompt.token,
            streamId: prompt.streamId,
            title: chosenTitle,
            type: prompt.type
        });
        if (!result?.id) throw new Error('WariSat n’a pas pu démarrer ce téléchargement.');
        this.downloadTokensByJobId.set(result.id, prompt.token);
        const earlyProgress = this.pendingDownloadProgress.get(result.id);
        if (earlyProgress) {
            this.pendingDownloadProgress.delete(result.id);
            this.updateDownloadProgress(earlyProgress);
        }
        return { id: result.id, title: result.title || chosenTitle };
    }

    sendDownloadAssistantMedia(prompt) {
        const overlay = this.downloadOverlayView;
        if (!overlay || !this.downloadOverlayReady || !this.visible || !prompt) return false;
        this.setDownloadOverlayBounds();
        if (this.downloadOverlayCurrentToken === prompt.token) {
            overlay.setVisible(true);
            return true;
        }
        overlay.webContents.send('film-download-overlay:media', prompt);
        overlay.setVisible(true);
        this.downloadOverlayCurrentToken = prompt.token;
        return true;
    }

    setDownloadOverlayExpanded(expanded) {
        this.downloadOverlayExpanded = Boolean(expanded);
        this.setDownloadOverlayBounds();
    }

    hideDownloadAssistant({ clearPrompt = false } = {}) {
        if (clearPrompt) {
            this.pendingDownloadRequests.clear();
            this.activeDownloadPrompt = null;
        }
        this.downloadOverlayView?.setVisible(false);
    }

    updateDownloadProgress(progress) {
        if (!progress?.id || !this.downloadOverlayView || !this.downloadOverlayReady) return false;
        const token = this.downloadTokensByJobId.get(progress.id);
        if (!token) {
            if (this.pendingDownloadProgress.size >= 25) {
                this.pendingDownloadProgress.delete(this.pendingDownloadProgress.keys().next().value);
            }
            this.pendingDownloadProgress.set(progress.id, { ...progress });
            return false;
        }
        const state = progress.state === 'completed' ? 'completed'
            : progress.state === 'error' ? 'error'
            : progress.state === 'cancelled' ? 'cancelled'
            : 'downloading';
        const message = progress.message || (
            state === 'completed' ? 'Téléchargement terminé. Retrouvez la vidéo dans Téléchargements.'
                : state === 'downloading' ? 'Téléchargement en cours · ' +
                    Math.round(Number(progress.downloadedBytes || 0) / (1024 * 1024)) + ' Mo reçus.'
                : state === 'cancelled' ? 'Téléchargement annulé.'
                : 'Le téléchargement a échoué.'
        );
        this.downloadOverlayView.webContents.send('film-download-overlay:progress', {
            token,
            state,
            message,
            downloadedBytes: progress.downloadedBytes,
            totalBytes: progress.totalBytes
        });
        if (['completed', 'error', 'cancelled'].includes(state)) {
            this.downloadTokensByJobId.delete(progress.id);
        }
        return true;
    }

    destroyDownloadOverlay() {
        const overlay = this.downloadOverlayView;
        this.downloadOverlayView = null;
        this.downloadOverlayReady = false;
        this.downloadOverlayLoading = null;
        this.downloadOverlayCurrentToken = null;
        const win = this.getWindow();
        if (win && !win.isDestroyed() && this.downloadOverlayResizeHandler) {
            win.removeListener('resize', this.downloadOverlayResizeHandler);
        }
        this.downloadOverlayResizeHandler = null;
        if (!overlay) return;
        try {
            if (win && !win.isDestroyed()) win.contentView.removeChildView(overlay);
        } catch (error) {
            console.warn('Retrait de l’assistant de téléchargement impossible :', error.message);
        }
        try {
            if (!overlay.webContents.isDestroyed()) overlay.webContents.destroy();
        } catch (error) {
            console.warn('Destruction de l’assistant de téléchargement impossible :', error.message);
        }
    }

    createView() {
        const win = this.assertWindow();

        if (this.view && this.webContents) {
            return this.view;
        }

        const view = new WebContentsView({
            webPreferences: {
                partition: this.partition,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true
            }
        });

        this.view = view;
        this.visible = false;
        this.lastBounds = null;
        this.lastError = null;

        win.contentView.addChildView(view);
        view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
        view.setVisible(false);

        const contents = view.webContents;

        contents.setWindowOpenHandler(details => this.handleWindowOpen(contents, details));

        contents.on('will-navigate', (event, navigationUrl) => {
            if (
                !normalizeHttpUrl(navigationUrl) ||
                this.shouldBlockPopup(navigationUrl, contents.getURL())
            ) {
                event.preventDefault();
            }
        });

        contents.on('will-redirect', (event, navigationUrl) => {
            if (
                !normalizeHttpUrl(navigationUrl) ||
                this.shouldBlockPopup(navigationUrl, contents.getURL())
            ) {
                event.preventDefault();
            }
        });

        contents.on('enter-html-full-screen', () => {
            this.setFilmFullscreen(true);
        });

        contents.on('leave-html-full-screen', () => {
            this.setFilmFullscreen(false);
        });

        contents.on('did-start-loading', () => {
            this.lastError = null;
            this.emitState({ loading: true, error: null });
        });

        contents.on('did-stop-loading', () => {
            this.emitState({ loading: false });
        });

        contents.on('did-navigate', () => {
            this.lastError = null;
            this.hideDownloadAssistant({ clearPrompt: true });
            this.emitState();
        });
        contents.on('did-navigate-in-page', () => this.emitState());

        contents.on(
            'did-fail-load',
            (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
                // -3 = navigation annulée ; -20 = requête bloquée par le bloqueur.
                // Ces annulations ne signifient pas que le serveur Films est indisponible.
                if (!isMainFrame || errorCode === -3 || errorCode === -20) return;

                this.lastError = String(errorDescription || 'Erreur de chargement') + ' (' + errorCode + ')';
                this.emitState({
                    loading: false,
                    failedURL: validatedURL
                });
            }
        );

        contents.on('render-process-gone', (_event, details) => {
            this.visible = false;
            this.view?.setVisible(false);
            this.hideDownloadAssistant({ clearPrompt: true });
            this.lastError = 'Le processus de la page Films s’est arrêté (' + details.reason + ').';
            this.emitState({ loading: false });
        });

        contents.on('destroyed', () => {
            this.onWebContentsDestroyed(contents);
            if (this.view === view) {
                this.view = null;
                this.loadingPromise = null;
                this.visible = false;
                this.lastBounds = null;
                this.lastError = null;
            }
        });

        this.emitState();
        this.onWebContentsCreated(contents);
        return view;
    }

    open(value = DEFAULT_FILMS_URL) {
        const url = normalizeHttpUrl(value);

        if (!url) {
            throw new Error('L’adresse du serveur Films est invalide.');
        }

        const view = this.createView();
        this.downloadAssistantArmed = true;
        const contents = view.webContents;

        // Éviter de relancer la navigation si la page est déjà chargée
        // ou si son premier chargement est toujours en cours.
        if (this.loadingPromise || (contents.getURL() && !this.lastError)) {
            this.emitState();
            return this.getState();
        }

        this.lastError = null;
        this.emitState({ loading: true, error: null });

        this.loadingPromise = contents.loadURL(url)
            .catch(error => {
                if (!isNavigationAbortedError(error)) {
                    this.lastError = error.message;
                    this.emitState({ loading: false });
                }
            })
            .finally(() => {
                this.loadingPromise = null;
                this.emitState({ loading: false });
            });

        // Ne pas attendre la fin du chargement réseau : la vue doit être
        // positionnée et affichée immédiatement pour rendre le chargement visible.
        return this.getState({ loading: true });
    }

    setBounds(bounds) {
        const win = this.assertWindow();
        const view = this.view;

        if (!view || !this.webContents) {
            return { success: false, reason: 'view-unavailable' };
        }

        if (
            !bounds ||
            !['x', 'y', 'width', 'height'].every(
                key => Number.isFinite(bounds[key])
            )
        ) {
            throw new Error('Les dimensions de la vue Films sont invalides.');
        }

        const [contentWidth, contentHeight] = win.getContentSize();

        const x = Math.max(0, Math.floor(bounds.x));
        const y = Math.max(0, Math.floor(bounds.y));
        const right = Math.min(contentWidth, Math.ceil(bounds.x + bounds.width));
        const bottom = Math.min(contentHeight, Math.ceil(bounds.y + bounds.height));
        const width = Math.max(0, right - x);
        const height = Math.max(0, bottom - y);

        if (x >= contentWidth || y >= contentHeight || width < 1 || height < 1) {
            view.setVisible(false);
            this.visible = false;
            return { success: false, reason: 'empty-bounds' };
        }

        this.lastBounds = { x, y, width, height };
        view.setBounds(this.lastBounds);

        return { success: true, bounds: this.lastBounds };
    }

    setVisible(visible) {
        if (typeof visible !== 'boolean') {
            throw new Error('La visibilité de Films doit être booléenne.');
        }

        const view = this.view;

        if (!view || !this.webContents) {
            return { success: false, visible: false };
        }

        if (visible && !this.lastBounds) {
            return { success: false, visible: false, reason: 'bounds-not-set' };
        }

        view.setVisible(visible);
        this.visible = visible;
        this.downloadAssistantArmed = visible;
        if (!visible) {
            this.hideDownloadAssistant({ clearPrompt: true });
            this.downloadOverlayCurrentToken = null;
        } else if (this.activeDownloadPrompt) {
            void this.ensureDownloadOverlay().then(() => {
                this.sendDownloadAssistantMedia(this.activeDownloadPrompt);
            });
        }
        this.emitState();

        return { success: true, visible };
    }

    async navigate(action) {
        const contents = this.webContents;

        if (!contents) {
            throw new Error('La vue Films n’est pas initialisée.');
        }

        switch (action) {
            case 'back':
                if (contents.canGoBack()) contents.goBack();
                break;
            case 'forward':
                if (contents.canGoForward()) contents.goForward();
                break;
            case 'reload':
                contents.reload();
                break;
            default:
                throw new Error('Commande de navigation Films invalide.');
        }

        return this.getState();
    }

    destroy() {
        const view = this.view;

        this.view = null;
        this.loadingPromise = null;
        this.visible = false;
        this.lastBounds = null;
        this.lastError = null;
        this.setFilmFullscreen(false);
        this.downloadAssistantArmed = false;
        this.downloadOverlayCurrentToken = null;
        this.pendingDownloadRequests.clear();
        this.downloadTokensByJobId.clear();
        this.pendingDownloadProgress.clear();
        this.activeDownloadPrompt = null;
        this.destroyDownloadOverlay();

        if (!view) return;

        const win = this.getWindow();

        try {
            if (win && !win.isDestroyed()) {
                win.contentView.removeChildView(view);
            }
        } catch (error) {
            console.warn('Retrait de la vue Films impossible :', error.message);
        }

        try {
            if (!view.webContents.isDestroyed()) {
                this.onWebContentsDestroyed(view.webContents);
                view.webContents.destroy();
            }
        } catch (error) {
            console.warn('Destruction du webContents Films impossible :', error.message);
        }
    }
}

module.exports = { FilmViewManager, DEFAULT_FILMS_URL, isNavigationAbortedError };
