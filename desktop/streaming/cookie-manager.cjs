function toNetscapeCookie(cookie) {
    const domain = String(cookie.domain || '').toLowerCase();
    const path = String(cookie.path || '/').replace(/[\t\r\n]/g, '');
    const name = String(cookie.name || '').replace(/[\t\r\n]/g, '');
    const value = String(cookie.value || '').replace(/[\t\r\n]/g, '');
    if (!domain || !name || !path) return null;

    const includeSubdomains = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const expires = Number.isFinite(cookie.expirationDate) ? Math.floor(cookie.expirationDate) : 0;
    const httpOnlyDomain = cookie.httpOnly ? `#HttpOnly_${domain}` : domain;
    return [
        httpOnlyDomain,
        includeSubdomains,
        path,
        cookie.secure ? 'TRUE' : 'FALSE',
        String(expires),
        name,
        value
    ].join('\t');
}

async function getCookiesForStream(electronSession, value) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return [];
    const cookies = await electronSession.cookies.get({ url: `${url.origin}${url.pathname}` });
    const host = url.hostname.toLowerCase();
    return cookies.filter(cookie => {
        const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase();
        return domain && (host === domain || host.endsWith(`.${domain}`));
    });
}

function serializeNetscapeCookies(cookies) {
    return [
        '# Netscape HTTP Cookie File',
        ...cookies.map(toNetscapeCookie).filter(Boolean)
    ].join('\n') + '\n';
}

module.exports = { getCookiesForStream, serializeNetscapeCookies, toNetscapeCookie };
