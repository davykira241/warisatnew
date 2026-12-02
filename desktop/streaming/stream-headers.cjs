const ALLOWED_HEADERS = new Set(['origin', 'referer', 'user-agent']);

function getAllowedStreamHeaders(headers = {}) {
    const result = {};
    for (const [name, rawValue] of Object.entries(headers)) {
        const key = name.toLowerCase();
        if (!ALLOWED_HEADERS.has(key) || typeof rawValue !== 'string' || /[\r\n]/.test(rawValue)) continue;
        const value = rawValue.trim();
        if (!value || value.length > 4096) continue;
        if (key === 'origin' || key === 'referer') {
            try {
                const url = new URL(value);
                if (!['http:', 'https:'].includes(url.protocol)) continue;
                url.username = '';
                url.password = '';
                result[key] = key === 'origin' ? url.origin : url.href;
            } catch {
                continue;
            }
        } else {
            result[key] = value;
        }
    }
    return result;
}

function quoteMpvConfig(value) {
    if (/[\r\n\0]/.test(value)) throw new Error('Une valeur de configuration MPV contient un caractère interdit.');
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t')}"`;
}

function createMpvConfig(headers, cookiesFile) {
    const safeHeaders = getAllowedStreamHeaders(headers);
    const lines = [];
    if (safeHeaders['user-agent']) lines.push(`user-agent=${quoteMpvConfig(safeHeaders['user-agent'])}`);
    if (safeHeaders.referer) lines.push(`referrer=${quoteMpvConfig(safeHeaders.referer)}`);
    if (safeHeaders.origin) {
        lines.push(`http-header-fields=${quoteMpvConfig(`Origin: ${safeHeaders.origin}`)}`);
    }
    if (cookiesFile) {
        lines.push('cookies=yes');
        lines.push(`cookies-file=${quoteMpvConfig(cookiesFile)}`);
    }
    return lines.join('\n');
}

module.exports = { createMpvConfig, getAllowedStreamHeaders };
