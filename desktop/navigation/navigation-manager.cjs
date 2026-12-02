const { normalizeHttpUrl } = require('../security/url-validator.cjs');

class NavigationManager {
    constructor({ tabManager }) {
        this.tabManager = tabManager;
    }

    getActiveView() {
        return this.tabManager?.getActiveView() || null;
    }

    navigate(url) {
        if (url === 'about:blank') {
            return this.getActiveView()?.webContents.loadURL('about:blank');
        }
        const normalized = normalizeHttpUrl(url);
        if (!normalized) throw new Error('Seule une URL HTTP ou HTTPS valide peut être chargée.');
        return this.getActiveView()?.webContents.loadURL(normalized);
    }

    goBack() {
        const webContents = this.getActiveView()?.webContents;
        if (!webContents) return false;
        if (webContents.navigationHistory?.canGoBack) {
            if (!webContents.navigationHistory.canGoBack()) return false;
        } else if (!webContents.canGoBack()) {
            return false;
        }
        webContents.goBack();
        return true;
    }

    goForward() {
        const webContents = this.getActiveView()?.webContents;
        if (!webContents) return false;
        if (webContents.navigationHistory?.canGoForward) {
            if (!webContents.navigationHistory.canGoForward()) return false;
        } else if (!webContents.canGoForward()) {
            return false;
        }
        webContents.goForward();
        return true;
    }

    reload() {
        this.getActiveView()?.webContents.reload();
    }

    stop() {
        this.getActiveView()?.webContents.stop();
    }

    getCurrentUrl() {
        return this.getActiveView()?.webContents.getURL() || '';
    }

    getNavigationState() {
        const webContents = this.getActiveView()?.webContents;
        if (!webContents) return { loading: false, url: '', canGoBack: false, canGoForward: false };
        return {
            loading: webContents.isLoading(),
            url: webContents.getURL(),
            canGoBack: Boolean(webContents.navigationHistory?.canGoBack()),
            canGoForward: Boolean(webContents.navigationHistory?.canGoForward())
        };
    }
}

module.exports = { NavigationManager };
