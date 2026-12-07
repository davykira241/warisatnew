import { resolveAndroidMediaUrl } from "./android/media-url-policy.mjs";

function getNativeMediaBridge() {
  return window.WarisatNativeMedia || null;
}

window.WarisatAndroidMedia = {
  supported: () => Boolean(getNativeMediaBridge()?.play),
  play(rawUrl, options = {}) {
    const media = resolveAndroidMediaUrl(rawUrl);
    const bridge = getNativeMediaBridge();
    if (!bridge?.play) throw new Error("Le lecteur Android natif n’est pas disponible.");
    const referer = typeof options.referer === 'string' ? options.referer : '';
    const accepted = bridge.play(media.url, referer);
    if (!accepted) throw new Error('Le lecteur Android n’a pas accepté cette adresse média.');
    return { accepted: true, format: media.format, url: media.url };
  },
  pause() { return Boolean(getNativeMediaBridge()?.pause?.()); },
  resume() { return Boolean(getNativeMediaBridge()?.resume?.()); },
  togglePause() { return Boolean(getNativeMediaBridge()?.togglePause?.()); },
  seekBy(milliseconds) { return Boolean(getNativeMediaBridge()?.seekBy?.(Number(milliseconds) || 0)); },
  setVolume(volume) {
    const normalized = Math.max(0, Math.min(1, Number(volume) || 0));
    return Boolean(getNativeMediaBridge()?.setVolume?.(normalized));
  },
  close() { return Boolean(getNativeMediaBridge()?.close?.()); },
  isVisible() { return Boolean(getNativeMediaBridge()?.isVisible?.()); }
};

window.dispatchEvent(new CustomEvent('warisatAndroidMediaReady'));
