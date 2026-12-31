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

function referrerForPolicy(referrerValue, targetValue, policyValue) {
    if (typeof referrerValue !== 'string' || !referrerValue || /[\r\n]/.test(referrerValue)) return '';
    try {
        const referrer = new URL(referrerValue);
        if (!['http:', 'https:'].includes(referrer.protocol) || referrer.username || referrer.password) return '';
        referrer.hash = '';

        const target = typeof targetValue === 'string' && targetValue
            ? new URL(targetValue)
            : null;
        if (target && !['http:', 'https:'].includes(target.protocol)) return '';
        const isDowngrade = referrer.protocol === 'https:' && target?.protocol === 'http:';
        const policy = typeof policyValue === 'string' ? policyValue.toLowerCase() : 'default';
        const origin = referrer.origin + '/';
        const full = referrer.href;

        switch (policy) {
            case 'no-referrer':
                return '';
            case 'same-origin':
                return target && target.origin === referrer.origin ? full : '';
            case 'origin':
                return origin;
            case 'strict-origin':
                return isDowngrade ? '' : origin;
            case 'no-referrer-when-downgrade':
                return isDowngrade ? '' : full;
            case 'unsafe-url':
                return full;
            case 'default':
            case 'strict-origin-when-cross-origin':
            default:
                if (target && target.origin === referrer.origin) return full;
                return isDowngrade ? '' : origin;
        }
    } catch {
        return '';
    }
}

function buildSignedFilmDownloadHeaders(webContents, details = {}, targetUrl = '') {
    const headers = {};
    const referrer = typeof details?.referrer?.url === 'string' && details.referrer.url
        ? details.referrer.url
        : webContents?.getURL?.();
    const policy = details?.referrer?.policy || 'default';
    const safeReferrer = referrerForPolicy(referrer, targetUrl || details?.url || '', policy);
    if (safeReferrer) headers.Referer = safeReferrer.slice(0, 2048);

    const userAgent = webContents?.getUserAgent?.();
    if (typeof userAgent === 'string' && userAgent && !/[\r\n]/.test(userAgent)) {
        headers['User-Agent'] = userAgent.slice(0, 512);
    }
    return headers;
}
module.exports = { isSignedFilmDownloadUrl, buildSignedFilmDownloadHeaders };
