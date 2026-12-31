const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('warisatDesktop', {
    onAuthDeepLink: callback => subscribe('warisat-auth-deep-link', callback),
    onPopupRequested: callback => subscribe('popup-requested', callback),
    onMediaStreamDetected: callback => subscribe('media-stream-detected', callback),
    onOfflineDownloadProgress: callback => subscribe('offline:download-progress', callback),
    onOfflineDownloadError: callback => subscribe('offline:download-error', callback),
    onOfflineMetadataUpdated: callback => subscribe('offline:metadata-updated', callback),
    getCurrentFilmMetadata: () => ipcRenderer.invoke('offline:get-film-page-metadata'),
    updateOfflineDownloadMetadata: (id, metadata) => ipcRenderer.invoke('offline:update-metadata', id, metadata),
    saveOfflineAccess: profile => ipcRenderer.invoke('offline:save-access', profile),
    getOfflineAccess: () => ipcRenderer.invoke('offline:get-access'),
    clearOfflineAccess: () => ipcRenderer.invoke('offline:clear-access'),
    onPlayerStateChanged: callback => subscribe('mpv-state-changed', callback),
    onNetworkLoadError: callback => subscribe('network-load-error', callback),
    onNetworkMonitorStatus: callback => subscribe('network-monitor-status', callback),
    onAdblockStatusChanged: callback => subscribe('adblock-status-changed', callback),
    onAdblockError: callback => subscribe('adblock-error', callback),
    onVpnStatusChanged: callback => subscribe('vpn-status-changed', callback),
    playWithMpv: url => ipcRenderer.invoke('play-with-mpv', url),
    playDetectedStream: streamId => ipcRenderer.invoke('play-detected-stream', streamId),
    openDetectedMediaWithAi: streamId => ipcRenderer.invoke('media-ai:open-detected', streamId),
    prepareDetectedBrowserUrl: streamId => ipcRenderer.invoke('media-ai:prepare-detected-browser-url', streamId),
    copyDetectedStream: streamId => ipcRenderer.invoke('copy-detected-stream', streamId),
    startOfflineDownload: (streamId, title, source = 'films') => ipcRenderer.invoke('offline:start-download', streamId, title, source),
    listOfflineDownloads: () => ipcRenderer.invoke('offline:list'),
    cancelOfflineDownload: id => ipcRenderer.invoke('offline:cancel', id),
    deleteOfflineDownload: id => ipcRenderer.invoke('offline:delete', id),
    playOfflineDownload: id => ipcRenderer.invoke('offline:play', id),
    commandMpv: command => ipcRenderer.invoke('mpv-command', command),
    getMpvStatus: () => ipcRenderer.invoke('mpv-status'),
    planMediaPlayback: input => ipcRenderer.invoke('media-ai:plan', input),
    prepareBrowserMediaUrl: input => ipcRenderer.invoke('media-ai:prepare-browser-url', input),
    recordMediaPlaybackOutcome: input => ipcRenderer.invoke('media-ai:record-outcome', input),
    shouldFallbackMediaPlayback: input => ipcRenderer.invoke('media-ai:should-fallback', input),
    classifyMediaPlaybackFailure: input => ipcRenderer.invoke('media-ai:classify-failure', input),
    getMediaAiStatus: () => ipcRenderer.invoke('media-ai:get-status'),
    getAdblockStatus: () => ipcRenderer.invoke('adblock:get-status'),
    setAdblockOption: (key, enabled) => ipcRenderer.invoke('adblock:set-option', key, enabled),
    setAdblockWhitelist: (domain, enabled) => ipcRenderer.invoke('adblock:set-whitelist', domain, enabled),
    refreshAdblockFilters: () => ipcRenderer.invoke('adblock:refresh-filters'),
    getVpnStatus: () => ipcRenderer.invoke('vpn:get-status'),
    getVpnServers: () => ipcRenderer.invoke('vpn:get-servers'),
    connectVpn: serverId => ipcRenderer.invoke('vpn:connect', serverId),
    disconnectVpn: () => ipcRenderer.invoke('vpn:disconnect'),
    importVpnConfiguration: () => ipcRenderer.invoke('vpn:import-dialog'),
    removeVpnConfiguration: serverId => ipcRenderer.invoke('vpn:remove', serverId),
    minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
    closeWindow: () => ipcRenderer.invoke('window:close'),
    getWindowState: () => ipcRenderer.invoke('window:get-state'),
    onWindowStateChanged: callback => subscribe('window-state-changed', callback),
    // Native WebContentsView used exclusively by the Films server.
    onFilmViewStateChanged: callback => subscribe('film-view:state-changed', callback),
    openFilmView: () => ipcRenderer.invoke('film-view:open'),
    setFilmViewBounds: bounds => ipcRenderer.invoke('film-view:set-bounds', bounds),
    setFilmViewVisible: visible => ipcRenderer.invoke('film-view:set-visible', visible),
    navigateFilmView: action => ipcRenderer.invoke('film-view:navigate', action),
    destroyFilmView: () => ipcRenderer.invoke('film-view:destroy'),
    openExternalUrl: url => ipcRenderer.invoke('open-external-url', url)
});
