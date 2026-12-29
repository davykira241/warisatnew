const AUTH_SCHEME = 'warisat:';
const AUTH_HOST = 'auth';
const AUTH_PATH = '/callback';

function parseWarisatAuthDeepLink(rawUrl) {
    if (typeof rawUrl !== 'string' || rawUrl.length > 16384) return null;
    try {
        const url = new URL(rawUrl);
        if (url.protocol !== AUTH_SCHEME || url.hostname !== AUTH_HOST || url.pathname !== AUTH_PATH) return null;
        return url.href;
    } catch {
        return null;
    }
}

function findWarisatAuthDeepLink(argv) {
    if (!Array.isArray(argv)) return null;
    for (const argument of argv) {
        const value = parseWarisatAuthDeepLink(argument);
        if (value) return value;
    }
    return null;
}

module.exports = { parseWarisatAuthDeepLink, findWarisatAuthDeepLink };
