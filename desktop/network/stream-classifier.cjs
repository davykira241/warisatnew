const MIME_TYPES = new Map([
    ['video/mp4', 'mp4'],
    ['video/x-m4v', 'm4v'],
    ['video/webm', 'webm'],
    ['video/quicktime', 'mov'],
    ['video/x-matroska', 'mkv']
]);

const EXTENSION_TYPES = new Map([
    ['m3u8', 'hls'],
    ['mpd', 'dash'],
    ['mp4', 'mp4'],
    ['m4v', 'm4v'],
    ['webm', 'webm'],
    ['mov', 'mov'],
    ['mkv', 'mkv'],
    ['ts', 'mpeg-ts'],
    ['m4s', 'segment']
]);

function classifyMediaResource(value, mimeType = '', resourceType = '') {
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

module.exports = { classifyMediaResource, isPlayableMedia };
