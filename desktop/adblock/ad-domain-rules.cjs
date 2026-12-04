'use strict';

const BLOCKED_AD_REDIRECT_DOMAINS = Object.freeze([
    'w1fky.com',
    'monetag.com'
]);

function isKnownAdRedirectUrl(value) {
    try {
        const hostname = new URL(String(value)).hostname.toLowerCase().replace(/\.$/, '');
        return BLOCKED_AD_REDIRECT_DOMAINS.some(domain =>
            hostname === domain || hostname.endsWith('.' + domain)
        );
    } catch {
        return false;
    }
}

module.exports = { BLOCKED_AD_REDIRECT_DOMAINS, isKnownAdRedirectUrl };
