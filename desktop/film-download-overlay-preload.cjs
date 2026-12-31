const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('warisatFilmDownload', {
    onMedia: callback => subscribe('film-download-overlay:media', callback),
    onStatus: callback => subscribe('film-download-overlay:status', callback),
    onProgress: callback => subscribe('film-download-overlay:progress', callback),
    start: (token, title) => ipcRenderer.invoke('film-download-overlay:start', token, title),
    setExpanded: expanded => ipcRenderer.send('film-download-overlay:expanded', Boolean(expanded)),
    hide: () => ipcRenderer.send('film-download-overlay:hide')
});
