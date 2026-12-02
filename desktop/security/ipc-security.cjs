const { normalizeHttpUrl } = require('./url-validator.cjs');

function isTrustedMainFrame(event, webContents) {
    return Boolean(
        event &&
        webContents &&
        event.sender === webContents &&
        event.senderFrame === webContents.mainFrame
    );
}

function validatePlaybackRequest(value) {
    const url = normalizeHttpUrl(value);
    if (!url) throw new Error('Seules les URL HTTP ou HTTPS peuvent être lues.');
    return url;
}

module.exports = { isTrustedMainFrame, validatePlaybackRequest };
