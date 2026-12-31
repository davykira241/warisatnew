class FrameManager {
    constructor() {
        this.frames = new Map();
    }

    update(frame, { rootSession = true, fallbackPageUrl = '' } = {}) {
        if (!frame || typeof frame.id !== 'string') return;
        if (!frame.parentId && rootSession) this.clear();
        const parent = typeof frame.parentId === 'string' ? this.frames.get(frame.parentId) : null;
        const frameUrl = typeof frame.url === 'string' ? frame.url : '';
        this.frames.set(frame.id, {
            url: frameUrl,
            frameUrl,
            parentId: frame.parentId || null,
            pageUrl: parent?.pageUrl || (rootSession && !frame.parentId ? frameUrl : fallbackPageUrl || frameUrl) || ''
        });
    }

    getPageUrl(frameId, fallback = '') {
        return this.frames.get(frameId)?.pageUrl || fallback;
    }

    getFrameUrl(frameId, fallback = '') {
        return this.frames.get(frameId)?.frameUrl || fallback;
    }

    clear() {
        this.frames.clear();
    }
}

module.exports = { FrameManager };
