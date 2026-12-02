const { getAllowedStreamHeaders } = require('../streaming/stream-headers.cjs');

class HeaderModifier {
    constructor(electronSession) {
        this.session = electronSession;
        this.rules = new Map();
        this.listener = (details, callback) => {
            let origin = '';
            try {
                origin = new URL(details.url).origin;
            } catch {
                callback({ requestHeaders: details.requestHeaders });
                return;
            }
            const rule = this.rules.get(origin);
            if (!rule) {
                callback({ requestHeaders: details.requestHeaders });
                return;
            }
            const requestHeaders = { ...details.requestHeaders };
            for (const name of rule.remove) delete requestHeaders[name];
            for (const [name, value] of Object.entries(rule.headers)) requestHeaders[name] = value;
            callback({ requestHeaders });
        };
        electronSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, this.listener);
    }

    setForOrigin(origin, headers = {}, remove = []) {
        const url = new URL(origin);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Origine HTTP invalide.');
        const safeHeaders = getAllowedStreamHeaders(headers);
        this.rules.set(url.origin, {
            headers: safeHeaders,
            remove: [...new Set(remove.map(name => String(name).toLowerCase()))].filter(name =>
                ['referer', 'origin', 'user-agent'].includes(name)
            )
        });
        return { success: true };
    }

    clearForOrigin(origin) {
        const url = new URL(origin);
        this.rules.delete(url.origin);
    }

    clear() {
        this.rules.clear();
    }

    detach() {
        this.session.webRequest.onBeforeSendHeaders(null);
    }
}

module.exports = { HeaderModifier };
