const { randomUUID } = require('node:crypto');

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

function suggestMediaTitle(urlValue, pageUrl = '') {
    for (const candidate of [urlValue, pageUrl]) {
        try {
            const url = new URL(candidate);
            const leaf = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
            const title = leaf.replace(/\.(?:m3u8|mp4|m4v|webm|mov|mkv)$/i, '');
            if (title && !/^(?:master|index|playlist|stream|video)$/i.test(title)) {
                return sanitizeDownloadTitle(title);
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
    createDownloadAssistantToken
};
