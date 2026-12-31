const { randomUUID } = require('node:crypto');

const VIDEO_EXTENSIONS = /\.(?:m3u8|mp4|m4v|webm|mov|mkv|mpd|ts|avi)$/i;
const GENERIC_MEDIA_NAMES = /^(?:master|index|playlist|stream|video|media|manifest|chunk|segment|file|player|get|download|api|hls|view|watch|play|source|proxy)$/i;
const GENERIC_PAGE_SEGMENTS = /^(?:movie|movies|film|films|home|accueil|streaming)$/i;

function sanitizeDownloadTitle(value, fallback = 'Vidéo WariSat') {
    const cleaned = String(value || '')
        .normalize('NFKC')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[. ]+|[. ]+$/g, '')
        .slice(0, 100);
    return cleaned || fallback;
}

function decodeTitle(value) {
    let result = String(value || '').trim().replace(/^["']|["']$/g, '');
    try { result = decodeURIComponent(result.replace(/\+/g, ' ')); } catch {}
    return result.replace(VIDEO_EXTENSIONS, '').trim();
}

function getHeader(headers, key) {
    if (!headers || typeof headers !== 'object') return '';
    const found = Object.entries(headers).find(([name]) => name.toLowerCase() === key);
    return typeof found?.[1] === 'string' ? found[1] : '';
}

function filenameFromContentDisposition(value) {
    const header = String(value || '');
    const encoded = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (encoded) return decodeTitle(encoded[1]);
    const quoted = header.match(/filename\s*=\s*"([^"]+)"/i);
    if (quoted) return decodeTitle(quoted[1]);
    const plain = header.match(/filename\s*=\s*([^;]+)/i);
    return plain ? decodeTitle(plain[1]) : '';
}

function usableTitle(value) {
    const decoded = decodeTitle(value).replace(/\.(?:php|asp|aspx|cgi|html?)$/i, '').trim();
    const title = sanitizeDownloadTitle(decoded, '');
    if (!title || GENERIC_MEDIA_NAMES.test(title) || /^\d{1,4}$/.test(title)) return '';
    return title;
}

function suggestMediaTitle(urlValue, pageUrl = '', responseHeaders = {}, pageTitle = '') {
    const headerTitle = [
        getHeader(responseHeaders, 'x-video-title'),
        getHeader(responseHeaders, 'x-movie-title'),
        getHeader(responseHeaders, 'x-content-title'),
        getHeader(responseHeaders, 'title'),
        filenameFromContentDisposition(getHeader(responseHeaders, 'content-disposition'))
    ];
    for (const candidate of headerTitle) {
        const title = usableTitle(candidate);
        if (title) return title;
    }

    for (const candidate of [urlValue, pageUrl]) {
        try {
            const url = new URL(candidate);
            for (const key of ['title', 'filename', 'file', 'name', 'movie', 'video', 'episode']) {
                const title = usableTitle(url.searchParams.get(key));
                if (title) return title;
            }
        } catch {}
    }

    // Une vraie URL de fichier vidéo est généralement plus fiable que le titre
    // générique du site qui héberge le lecteur.
    for (const candidate of [urlValue]) {
        try {
            const url = new URL(candidate);
            const segments = url.pathname.split('/').filter(Boolean).reverse();
            for (const segment of segments) {
                const title = usableTitle(segment);
                if (title) return title;
            }
        } catch {}
    }

    const documentTitle = usableTitle(pageTitle);
    if (documentTitle) return documentTitle;

    for (const candidate of [pageUrl]) {
        try {
            const url = new URL(candidate);
            const segments = url.pathname.split('/').filter(Boolean).reverse();
            for (const segment of segments) {
                if (GENERIC_PAGE_SEGMENTS.test(decodeTitle(segment))) continue;
                const title = usableTitle(segment);
                if (title) return title;
            }
        } catch {}
    }
    return 'Vidéo WariSat';
}

function createDownloadAssistantToken() {
    return randomUUID();
}

module.exports = {
    sanitizeDownloadTitle,
    suggestMediaTitle,
    filenameFromContentDisposition,
    createDownloadAssistantToken
};
