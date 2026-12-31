'use strict';

class FilmSiteDownloadCapture {
    constructor({
        getFilmsWebContents = () => null,
        getDownloadManager = () => null,
        getOfflineAccess = async () => ({ allowed: false }),
        onError = () => {}
    } = {}) {
        this.getFilmsWebContents = getFilmsWebContents;
        this.getDownloadManager = getDownloadManager;
        this.getOfflineAccess = getOfflineAccess;
        this.onError = typeof onError === 'function' ? onError : () => {};
        this.session = null;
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

    handleWillDownload(_event, item, webContents) {
        const filmContents = this.getFilmsWebContents();
        if (!filmContents || webContents !== filmContents) return false;
        if (!item || typeof item.pause !== 'function' || typeof item.setSavePath !== 'function') {
            this.reportError(new Error('Le téléchargement natif du site Films ne peut pas être contrôlé.'));
            return false;
        }

        try { item.pause(); } catch {}
        void this.capture(item);
        return true;
    }

    async capture(item) {
        let manager = null;
        let started = null;
        try {
            const access = await this.getOfflineAccess();
            if (!access?.allowed) {
                throw new Error('Téléchargement du site Films bloqué : reconnectez-vous pour vérifier votre abonnement et votre accès Hors ligne.');
            }
            manager = this.getDownloadManager();
            if (!manager || typeof manager.startExternalDownload !== 'function') {
                throw new Error('Le gestionnaire Hors ligne n’est pas disponible.');
            }

            started = await manager.startExternalDownload({
                fileName: item.getFilename?.() || '',
                mimeType: item.getMimeType?.() || '',
                contentDisposition: item.getContentDisposition?.() || '',
                totalBytes: item.getTotalBytes?.() || 0,
                cancel: () => item.cancel?.()
            });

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
            item.resume?.();
            return { success: true, id: started.id };
        } catch (error) {
            try { item.cancel?.(); } catch {}
            if (started && manager) {
                await manager.failExternalDownload(started.id, error.message, false).catch(() => {});
            }
            this.reportError(error);
            return { success: false, message: String(error?.message || error) };
        }
    }

    reportError(error) {
        try {
            this.onError({
                message: String(error?.message || error || 'Le téléchargement du site Films a échoué.').slice(0, 220)
            });
        } catch {}
    }

    dispose() {
        if (this.session) {
            this.session.removeListener?.('will-download', this.handleWillDownload);
            this.session = null;
        }
    }
}

module.exports = { FilmSiteDownloadCapture };
