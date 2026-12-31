const MIME_TYPES = new Map([
    ['video/mp4', 'mp4'],
    ['video/x-m4v', 'm4v'],
    ['video/webm', 'webm'],
    ['video/quicktime', 'mov'],
    ['video/x-matroska', 'mkv'],
    ['video/mp2t', 'mpeg-ts'],
    ['video/x-msvideo', 'avi'],
    ['video/avi', 'avi']
]);

const EXTENSION_TYPES = new Map([
    ['m3u8', 'hls'],
    ['mpd', 'dash'],
    ['mp4', 'mp4'],
    ['m4v', 'm4v'],
    ['webm', 'webm'],
    ['mov', 'mov'],
    ['mkv', 'mkv'],
    ['avi', 'avi'],
    ['ts', 'mpeg-ts'],
    ['m4s', 'segment']
]);

function extensionFromContentDisposition(value) {
    const header = String(value || '');
    const encoded = header.match(/filename\\*\\s*=\\s*UTF-8''([^;]+)/i);
    const quoted = header.match(/filename\\s*=\\s*"([^"]+)"/i);
    const plain = header.match(/filename\\s*=\\s*([^;]+)/i);
    const raw = encoded?.[1] || quoted?.[1] || plain?.[1] || '';
    if (!raw) return '';
    let name = raw.trim();
    try { name = decodeURIComponent(name); } catch {}
    return name.split(/[\\/]/).pop().match(/\\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() || '';
}

function classifyMediaResource(value, mimeType = '', resourceType = '', responseHeaders = {}) {
    let url;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (['Image', 'Script', 'Stylesheet', 'Font'].includes(resourceType)) return null;

    const normalizedMime = String(mimeType).split(';', 1)[0].trim().toLowerCase();
    if (/^(?:image\/|text\/(?:css|html|javascript)|application\/javascript)/i.test(normalizedMime)) return null;

    const extension = url.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
    if (extension && EXTENSION_TYPES.has(extension)) {
        return { type: EXTENSION_TYPES.get(extension), extension };
    }
    const dispositionExtension = extensionFromContentDisposition(
        responseHeaders?.['content-disposition'] || responseHeaders?.['Content-Disposition']
    );
    if (dispositionExtension && EXTENSION_TYPES.has(dispositionExtension)) {
        return { type: EXTENSION_TYPES.get(dispositionExtension), extension: dispositionExtension };
    }
    if (normalizedMime === 'application/vnd.apple.mpegurl' || normalizedMime === 'application/x-mpegurl') {
        return { type: 'hls', extension: 'm3u8' };
    }
    if (normalizedMime === 'application/dash+xml') return { type: 'dash', extension: 'mpd' };
    if (MIME_TYPES.has(normalizedMime)) {
        const type = MIME_TYPES.get(normalizedMime);
        return { type, extension: type };
    }
    if (normalizedMime.startsWith('video/')) {
        return { type: normalizedMime.slice('video/'.length), extension: null };
    }
    if (resourceType === 'Media' && normalizedMime.startsWith('application/octet-stream')) {
        return { type: 'media', extension: null };
    }
    return null;
}

function isPlayableMedia(candidate) {
    return Boolean(candidate && candidate.type !== 'segment');
}

module.exports = { classifyMediaResource, isPlayableMedia, extensionFromContentDisposition };
