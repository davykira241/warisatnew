'use strict';

const SIGNED_DOWNLOAD_HOST = 'vidzy.org';
const VIDEO_PATH_EXTENSION = /\.(?:mp4|m4v|mkv|webm|mov|avi|ts|m2ts)$/i;

function isSignedFilmDownloadUrl(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 8192 || /[\r\n]/.test(value)) {
        return false;
    }
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
        const trustedHost = hostname === SIGNED_DOWNLOAD_HOST || hostname.endsWith('.' + SIGNED_DOWNLOAD_HOST);
        if (url.protocol !== 'https:' || url.username || url.password || !trustedHost) return false;
        if (!url.pathname.startsWith('/dl/') || !VIDEO_PATH_EXTENSION.test(url.pathname)) return false;

        const expires = url.searchParams.get('e') || '';
        const signature = url.searchParams.get('s') || '';
        return /^\d{9,12}$/.test(expires) && signature.length > 0 && signature.length <= 2048;
    } catch {
        return false;
    }
}

function buildSignedFilmDownloadHeaders(webContents, details = {}) {
    const headers = {};
    const referrer = typeof details?.referrer?.url === 'string' && details.referrer.url
        ? details.referrer.url
        : webContents?.getURL?.();
    if (typeof referrer === 'string' && referrer && !/[\r\n]/.test(referrer)) {
        try {
            const parsed = new URL(referrer);
            if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
                headers.Referer = referrer.slice(0, 2048);
            }
        } catch {}
    }

    const userAgent = webContents?.getUserAgent?.();
    if (typeof userAgent === 'string' && userAgent && !/[\r\n]/.test(userAgent)) {
        headers['User-Agent'] = userAgent.slice(0, 512);
    }
    return headers;
}

module.exports = { isSignedFilmDownloadUrl, buildSignedFilmDownloadHeaders };
