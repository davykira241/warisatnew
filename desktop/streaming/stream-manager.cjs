const { validatePlaybackRequest } = require('../security/ipc-security.cjs');
const { getCookiesForStream } = require('./cookie-manager.cjs');
const { classifyMediaResource } = require('./stream-classifier.cjs');

class StreamManager {
    constructor({ mpvManager, electronSession }) {
        this.mpvManager = mpvManager;
        this.electronSession = electronSession;
    }

    classify(url, mimeType = '', resourceType = '') {
        return classifyMediaResource(url, mimeType, resourceType);
    }

    playManual(value) {
        return this.mpvManager.play({ url: validatePlaybackRequest(value) });
    }

    async playDetected(stream) {
        if (!stream || typeof stream.url !== 'string') {
            throw new Error('Le flux vidéo n’est plus disponible.');
        }
        const url = validatePlaybackRequest(stream.url);
        let cookies;
        try {
            cookies = await getCookiesForStream(this.electronSession, url);
        } catch (error) {
            throw new Error('Les informations de session nécessaires au flux sont indisponibles.', { cause: error });
        }
        return this.mpvManager.play({
            url,
            headers: stream.headers,
            cookies
        });
    }
}

module.exports = { StreamManager };
