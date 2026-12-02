const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHttpUrl } = require('./url-validator.cjs');
const { isTrustedMainFrame, validatePlaybackRequest } = require('./ipc-security.cjs');

test('playback URL validation accepts HTTP(S) without altering signed query strings', () => {
    const signedUrl = 'https://media.example/live.m3u8?token=a%2Fb&expires=123';
    assert.equal(normalizeHttpUrl(signedUrl), signedUrl);
    assert.equal(validatePlaybackRequest(signedUrl), signedUrl);
    assert.equal(normalizeHttpUrl('file:///etc/passwd'), null);
    assert.equal(normalizeHttpUrl('javascript:alert(1)'), null);
    assert.throws(() => validatePlaybackRequest('data:text/html,test'));
});

test('IPC requests are restricted to the trusted top-level frame', () => {
    const mainFrame = {};
    const webContents = { mainFrame };
    assert.equal(isTrustedMainFrame({ sender: webContents, senderFrame: mainFrame }, webContents), true);
    assert.equal(isTrustedMainFrame({ sender: webContents, senderFrame: {} }, webContents), false);
    assert.equal(isTrustedMainFrame({ sender: {}, senderFrame: mainFrame }, webContents), false);
});
