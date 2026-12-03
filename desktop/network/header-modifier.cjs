const { getAllowedStreamHeaders } = require('../streaming/stream-headers.cjs');

class HeaderModifier {
    constructor() {
        this.rules = new Map();
    }

    apply(details) {
        let origin = '';
        try {
            origin = new URL(details.url).origin;
        } catch {
            return { requestHeaders: details.requestHeaders };
        }
        const rule = this.rules.get(origin);
        if (!rule) return { requestHeaders: details.requestHeaders };
        const requestHeaders = { ...details.requestHeaders };
        for (const name of rule.remove) delete requestHeaders[name];
        for (const [name, value] of Object.entries(rule.headers)) requestHeaders[name] = value;
        return { requestHeaders };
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

}

module.exports = { HeaderModifier };
