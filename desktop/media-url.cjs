const { normalizeHttpUrl } = require('./security/url-validator.cjs');
const VIDEO_EXTENSIONS = /\.(?:m3u8|mpd|mp4|m4v|mkv|webm|mov|avi|ts|m2ts)$/i;

function isDirectMediaUrl(value) {
    const normalized = normalizeHttpUrl(value);
    if (!normalized) return false;
    return VIDEO_EXTENSIONS.test(new URL(normalized).pathname);
}

module.exports = { isDirectMediaUrl, normalizeHttpUrl };
