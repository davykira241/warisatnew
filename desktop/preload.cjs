const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('warisatDesktop', {
    onPopupRequested: callback => subscribe('popup-requested', callback),
    onMediaStreamDetected: callback => subscribe('media-stream-detected', callback),
    onPlayerStateChanged: callback => subscribe('mpv-state-changed', callback),
    onNetworkLoadError: callback => subscribe('network-load-error', callback),
    onNetworkMonitorStatus: callback => subscribe('network-monitor-status', callback),
    onBrowserNavigationStarted: callback => subscribe('browser-navigation-started', callback),
    onBrowserNavigationState: callback => subscribe('browser-navigation-state', callback),
    onBrowserNavigationDidNavigate: callback => subscribe('browser-navigation-did-navigate', callback),
    playWithMpv: url => ipcRenderer.invoke('play-with-mpv', url),
    playDetectedStream: streamId => ipcRenderer.invoke('play-detected-stream', streamId),
    copyDetectedStream: streamId => ipcRenderer.invoke('copy-detected-stream', streamId),
    commandMpv: command => ipcRenderer.invoke('mpv-command', command),
    getMpvStatus: () => ipcRenderer.invoke('mpv-status'),
    setAdBlockEnabled: enabled => ipcRenderer.invoke('set-ad-block-enabled', enabled),
    navigateTVFrame: action => ipcRenderer.invoke('navigate-tv-frame', action),
    navigateTVUrl: url => ipcRenderer.invoke('navigate-tv-url', url),
    setBrowserBounds: bounds => ipcRenderer.invoke('set-browser-bounds', bounds),
    setBrowserVisible: visible => ipcRenderer.invoke('set-browser-visible', visible),
    minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
    closeWindow: () => ipcRenderer.invoke('window:close'),
    getWindowState: () => ipcRenderer.invoke('window:get-state'),
    onWindowStateChanged: callback => subscribe('window-state-changed', callback),
    openExternalUrl: url => ipcRenderer.invoke('open-external-url', url)
});
