const { normalizeHttpUrl } = require('../security/url-validator.cjs');
const { isDirectMediaUrl } = require('../media-url.cjs');

class PopupManager {
    constructor({ tabManager, onPopup, onMediaPopup }) {
        this.tabManager = tabManager;
        this.onPopup = onPopup || (() => {});
        this.onMediaPopup = onMediaPopup || (() => {});
    }

    handlePopup(details) {
        const normalized = normalizeHttpUrl(details?.url);
        if (!normalized) return { action: 'deny' };
        if (isDirectMediaUrl(normalized)) {
            this.onMediaPopup(normalized);
            return { action: 'deny' };
        }
        const tabId = this.tabManager.createTab({ url: normalized, activate: true });
        this.onPopup({ url: normalized, tabId });
        return { action: 'deny' };
    }
}

module.exports = { PopupManager };
