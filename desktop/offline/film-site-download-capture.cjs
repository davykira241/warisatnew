'use strict';

const { isSignedFilmDownloadUrl } = require('./signed-film-download-url.cjs');

class FilmSiteDownloadCapture {
    constructor({
        getFilmsWebContents = () => null,
        getDownloadManager = () => null,
        getOfflineAccess = async () => ({ allowed: false }),
        getFilmMetadata = async () => null,
        onError = () => {}
    } = {}) {
        this.getFilmsWebContents = getFilmsWebContents;
        this.getDownloadManager = getDownloadManager;
        this.getOfflineAccess = getOfflineAccess;
        this.getFilmMetadata = typeof getFilmMetadata === 'function' ? getFilmMetadata : async () => null;
        this.onError = typeof onError === 'function' ? onError : () => {};
        this.session = null;
        this.pendingSignedDownloads = new Map();
        this.handleWillDownload = this.handleWillDownload.bind(this);
    }

    attach(electronSession) {
        if (!electronSession || typeof electronSession.on !== 'function') {
            throw new TypeError('La session Electron est requise pour capter les téléchargements du site Films.');
        }
        if (this.session) this.dispose();
        this.session = electronSession;
        this.session.on('will-download', this.handleWillDownload);
        return true;
    }

    trackSignedDownload(value) {
        if (!isSignedFilmDownloadUrl(value)) return false;
        const now = Date.now();
        for (const [url, pending] of this.pendingSignedDownloads) {
            if (!pending || now - pending.startedAt > 2 * 60 * 60 * 1000) {
                this.pendingSignedDownloads.delete(url);
            }
        }
        if (this.pendingSignedDownloads.has(value)) return false;
        this.pendingSignedDownloads.set(value, { startedAt: now });
        while (this.pendingSignedDownloads.size > 20) {
            this.pendingSignedDownloads.delete(this.pendingSignedDownloads.keys().next().value);
        }
        return true;
    }

    forgetSignedDownload(value) {
        if (typeof value !== 'string') return false;
        return this.pendingSignedDownloads.delete(value);
    }

    handleResponseHeaders(details = {}) {
        const value = typeof details.url === 'string' ? details.url : '';
        if (!this.pendingSignedDownloads.has(value)) return {};
        const status = Number(details.statusCode || 0);
        if (status !== 403 && status !== 410) return {};
        this.pendingSignedDownloads.delete(value);
        this.reportError({
            code: 'token-expired',
            message: 'Le lien de téléchargement signé a expiré ou a été refusé (HTTP ' + status + '). Retournez au lecteur Films et recliquez sur SD/HD pour générer un nouveau lien.'
        });
        return { cancel: true };
    }

    handleRequestCompleted(details = {}) {
        const value = typeof details.url === 'string' ? details.url : '';
        if (!this.pendingSignedDownloads.has(value)) return false;
        const status = Number(details.statusCode || 0);
        if (status === 403 || status === 410) {
            this.pendingSignedDownloads.delete(value);
            this.reportError({
                code: 'token-expired',
                message: 'Le lien de téléchargement signé a expiré ou a été refusé (HTTP ' + status + '). Retournez au lecteur Films et recliquez sur SD/HD pour générer un nouveau lien.'
            });
            return true;
        }
        if (status >= 200 && status < 300) {
            this.pendingSignedDownloads.delete(value);
            return true;
        }
        if (status >= 400) {
            this.pendingSignedDownloads.delete(value);
            this.reportError({
                code: 'http-error',
                message: 'Le serveur de téléchargement a répondu HTTP ' + status + '. Retournez au lecteur Films puis relancez le téléchargement.'
            });
            return true;
        }
        return false;
    }

    handleRequestError(details = {}) {
        const value = typeof details.url === 'string' ? details.url : '';
        if (!this.pendingSignedDownloads.has(value)) return false;
        this.pendingSignedDownloads.delete(value);
        const reason = String(details.error || '');
        this.reportError({
            code: 'network-error',
            message: reason.includes('ERR_ABORTED')
                ? 'La demande de téléchargement a été interrompue. Recliquez sur SD/HD dans le lecteur Films.'
                : 'La connexion au serveur de téléchargement a échoué. Vérifiez la route réseau/VPN puis recliquez sur SD/HD.'
        });
        return true;
    }

    handleWillDownload(_event, item, webContents) {
        const filmContents = this.getFilmsWebContents();
        if (!filmContents || webContents !== filmContents) return false;
        if (!item || typeof item.pause !== 'function' || typeof item.setSavePath !== 'function') {
            this.reportError(new Error('Le téléchargement natif du site Films ne peut pas être contrôlé.'));
            return false;
        }

        let manager = null;
        let started = null;
        try {
            // Réserver le fichier et définir le chemin dans le callback will-download
            // avant tout await : Electron limite setSavePath à cet événement.
            item.pause();
            manager = this.getDownloadManager();
            if (!manager || typeof manager.startExternalDownload !== 'function') {
                throw new Error('Le gestionnaire Hors ligne n’est pas disponible.');
            }
            started = manager.startExternalDownload({
                fileName: item.getFilename?.() || '',
                mimeType: item.getMimeType?.() || '',
                contentDisposition: item.getContentDisposition?.() || '',
                totalBytes: item.getTotalBytes?.() || 0,
                cancel: () => item.cancel?.()
            });
            if (!started || typeof started.then === 'function' || typeof started.id !== 'string' ||
                typeof started.filePath !== 'string') {
                throw new Error('La réservation du fichier temporaire Hors ligne n’a pas abouti.');
            }

            item.setSavePath(started.filePath);
            item.on('updated', () => {
                const accepted = manager.reportExternalDownloadProgress(
                    started.id,
                    item.getReceivedBytes?.() || 0,
                    item.getTotalBytes?.() || 0
                );
                if (!accepted) {
                    try { item.cancel(); } catch {}
                }
            });
            item.once('done', (_event, state) => {
                if (state === 'completed') {
                    void manager.completeExternalDownload(started.id).catch(async error => {
                        await manager.failExternalDownload(started.id, error.message, false);
                        this.reportError(error);
                    });
                } else {
                    const cancelled = state === 'cancelled';
                    const message = state === 'interrupted'
                        ? 'Le site Films a interrompu le téléchargement.'
                        : 'Téléchargement du site Films annulé.';
                    void manager.failExternalDownload(started.id, message, cancelled);
                }
            });

            void this.captureFilmMetadata(manager, started.id, filmContents);
            void this.authorizeAndResume(item, manager, started);
            return true;
        } catch (error) {
            try { item.cancel?.(); } catch {}
            if (started && manager && typeof manager.failExternalDownload === 'function') {
                void manager.failExternalDownload(started.id, error.message, false).catch(() => {});
            }
            this.reportError(error);
            return false;
        }
    }

    async captureFilmMetadata(manager, id, webContents) {
        try {
            const metadata = await this.getFilmMetadata(webContents);
            if (metadata && typeof manager?.setExternalDownloadMetadata === 'function') {
                await manager.setExternalDownloadMetadata(id, metadata);
            }
            return metadata || null;
        } catch {
            // Les métadonnées sont facultatives : une page qui ne les expose pas
            // ne doit jamais interrompre ni retarder le téléchargement vidéo.
            return null;
        }
    }

    async authorizeAndResume(item, manager, started) {
        try {
            const access = await this.getOfflineAccess();
            if (!access?.allowed) {
                throw new Error('Téléchargement du site Films bloqué : reconnectez-vous pour vérifier votre abonnement et votre accès Hors ligne.');
            }
            item.resume?.();
            return { success: true, id: started.id };
        } catch (error) {
            try { item.cancel?.(); } catch {}
            await manager.failExternalDownload(started.id, error.message, false).catch(() => {});
            this.reportError(error);
            return { success: false, message: String(error?.message || error) };
        }
    }

    reportError(error) {
        try {
            const code = typeof error?.code === 'string' && /^[a-z0-9_-]{1,40}$/i.test(error.code)
                ? error.code
                : undefined;
            this.onError({
                ...(code ? { code } : {}),
                message: String(error?.message || error || 'Le téléchargement du site Films a échoué.').slice(0, 220)
            });
        } catch {}
    }

    dispose() {
        if (this.session) {
            this.session.removeListener?.('will-download', this.handleWillDownload);
            this.session = null;
        }
        this.pendingSignedDownloads.clear();
    }
}

module.exports = { FilmSiteDownloadCapture };
