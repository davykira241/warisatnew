'use strict';

const { WebContentsView } = require('electron');
const { normalizeHttpUrl } = require('./security/url-validator.cjs');

function isNavigationAbortedError(error) {
    const code = error?.errno ?? error?.code;
    const message = String(error?.message || error || '');
    return code === -3 || code === -20 || code === 'ERR_ABORTED' ||
        code === 'ERR_BLOCKED_BY_CLIENT' || /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/i.test(message);
}

const DEFAULT_FILMS_URL = 'https://french-stream.net';

class FilmViewManager {
    constructor({ getWindow, partition, onStateChange = () => {}, onWebContentsCreated = () => {}, onWebContentsDestroyed = () => {}, shouldBlockPopup = () => false, onSignedDownloadPopup = () => false, onDirectMediaPopup = () => {} }) {
        if (typeof getWindow !== 'function') {
            throw new TypeError('getWindow doit être une fonction.');
        }

        this.getWindow = getWindow;
        this.partition = partition;
        this.onStateChange = onStateChange;
        this.onWebContentsCreated = onWebContentsCreated;
        this.onWebContentsDestroyed = onWebContentsDestroyed;
        this.shouldBlockPopup = shouldBlockPopup;
        this.onSignedDownloadPopup = onSignedDownloadPopup;
        this.onDirectMediaPopup = onDirectMediaPopup;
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
        // Les URL signées SD/HD démarrent un téléchargement natif dans cette vue,
        // sans ouvrir une fenêtre secondaire ni naviguer vers le CDN.
        try {
            if (this.onSignedDownloadPopup(details.url, contents, details) === true) {
                return { action: 'deny' };
            }
        } catch (error) {
            console.warn('Démarrage du téléchargement signé impossible :', error.message);
        }

        const targetUrl = normalizeHttpUrl(details.url);
        if (!targetUrl) return { action: 'deny' };

        const sourceUrl = details.referrer?.url || contents.getURL();
        if (this.shouldBlockPopup(targetUrl, sourceUrl)) return { action: 'deny' };

        this.onDirectMediaPopup(targetUrl);
        return { action: 'deny' };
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
