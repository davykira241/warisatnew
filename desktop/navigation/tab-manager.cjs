const { WebContentsView } = require('electron');
const { normalizeHttpUrl } = require('../security/url-validator.cjs');

class TabManager {
    constructor({ browserWindow, electronSession, onViewCreated, onViewActivated }) {
        this.browserWindow = browserWindow;
        this.electronSession = electronSession;
        this.onViewCreated = onViewCreated || (() => {});
        this.onViewActivated = onViewActivated || (() => {});
        this.tabs = new Map();
        this.activeTabId = null;
        this.bounds = { x: 0, y: 0, width: 0, height: 0 };
        this.visible = false;
    }

    createTab({ url = 'about:blank', activate = true } = {}) {
        const view = new WebContentsView({
            webPreferences: {
                session: this.electronSession,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true
            }
        });
        const id = `tab-${Date.now()}-${this.tabs.size + 1}`;
        this.tabs.set(id, view);
        view.setBounds(this.bounds);
        view.setVisible(false);
        this.browserWindow.contentView.addChildView(view);
        this.onViewCreated(view, id);

        if (activate) this.activateTab(id);
        const normalized = normalizeHttpUrl(url);
        if (normalized) void view.webContents.loadURL(normalized);
        return id;
    }

    activateTab(id) {
        if (!this.tabs.has(id)) return false;
        for (const [tabId, view] of this.tabs) {
            view.setVisible(tabId === id && this.visible);
        }
        this.activeTabId = id;
        this.onViewActivated(id);
        return true;
    }

    closeTab(id) {
        const view = this.tabs.get(id);
        if (!view) return false;
        this.browserWindow.contentView.removeChildView(view);
        view.webContents.close();
        this.tabs.delete(id);
        if (this.activeTabId === id) {
            const nextId = this.tabs.keys().next().value || null;
            this.activeTabId = null;
            if (nextId) this.activateTab(nextId);
        }
        return true;
    }

    getActiveView() {
        return this.activeTabId ? this.tabs.get(this.activeTabId) || null : null;
    }

    getActiveTabId() {
        return this.activeTabId;
    }

    setBounds(bounds) {
        if (!bounds || !Number.isInteger(bounds.x) || !Number.isInteger(bounds.y)
            || !Number.isInteger(bounds.width) || !Number.isInteger(bounds.height)) {
            throw new Error('Les dimensions du navigateur sont invalides.');
        }
        if (bounds.width < 0 || bounds.height < 0 || bounds.x < 0 || bounds.y < 0) {
            throw new Error('Les dimensions du navigateur sont hors limites.');
        }
        this.bounds = bounds;
        const activeView = this.getActiveView();
        if (activeView) activeView.setBounds(bounds);
    }

    setVisible(visible) {
        this.visible = Boolean(visible);
        const activeView = this.getActiveView();
        if (activeView) activeView.setVisible(this.visible);
    }

    destroy() {
        for (const view of this.tabs.values()) {
            this.browserWindow.contentView.removeChildView(view);
            view.webContents.close();
        }
        this.tabs.clear();
        this.activeTabId = null;
    }
}

module.exports = { TabManager };
