class FrameManager {
    constructor() {
        this.frames = new Map();
    }

    update(frame, { rootSession = true, fallbackPageUrl = '' } = {}) {
        if (!frame || typeof frame.id !== 'string') return;
        if (!frame.parentId && rootSession) this.clear();
        const parent = typeof frame.parentId === 'string' ? this.frames.get(frame.parentId) : null;
        this.frames.set(frame.id, {
            url: typeof frame.url === 'string' ? frame.url : '',
            parentId: frame.parentId || null,
            pageUrl: parent?.pageUrl || (rootSession && !frame.parentId ? frame.url : fallbackPageUrl || frame.url) || ''
        });
    }

    getPageUrl(frameId, fallback = '') {
        return this.frames.get(frameId)?.pageUrl || fallback;
    }

    clear() {
        this.frames.clear();
    }
}

module.exports = { FrameManager };
