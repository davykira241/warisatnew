const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWarisatAuthDeepLink, findWarisatAuthDeepLink } = require('./auth-deep-link.cjs');

test('accepts only the WariSat auth callback URL', () => {
    assert.equal(parseWarisatAuthDeepLink('warisat://auth/callback?code=abc'), 'warisat://auth/callback?code=abc');
    assert.equal(parseWarisatAuthDeepLink('warisat://auth/callback#access_token=abc'), 'warisat://auth/callback#access_token=abc');
    assert.equal(parseWarisatAuthDeepLink('https://warisat1.netlify.app/auth/callback'), null);
    assert.equal(parseWarisatAuthDeepLink('warisat://other/callback'), null);
    assert.equal(parseWarisatAuthDeepLink('warisat://auth/other'), null);
    assert.equal(parseWarisatAuthDeepLink('javascript:alert(1)'), null);
    assert.equal(parseWarisatAuthDeepLink('warisat://auth/callback' + 'x'.repeat(17000)), null);
});

test('finds WariSat callback URL in the second-instance command line', () => {
    assert.equal(
        findWarisatAuthDeepLink(['WariSat.exe', '--some-flag', 'warisat://auth/callback?code=one']),
        'warisat://auth/callback?code=one'
    );
    assert.equal(findWarisatAuthDeepLink(['WariSat.exe', 'https://example.com']), null);
});
