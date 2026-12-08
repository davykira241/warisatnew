import { resolveAndroidMediaUrl } from "./android/media-url-policy.mjs";

function getNativeBridge() {
  return window.WarisatNativeMedia || null;
}

window.WarisatAndroidMedia = {
  supported: () => Boolean(getNativeBridge()?.play),
  play(rawUrl, options = {}) {
    const media = resolveAndroidMediaUrl(rawUrl);
    const bridge = getNativeBridge();
    if (!bridge?.play) throw new Error("Le lecteur natif Media3 n’est pas disponible.");
    const title = typeof options.title === "string" && options.title.trim()
      ? options.title.trim()
      : "WariSat";
    const allowHttp = Boolean(options.allowHttp);
    const referer = typeof options.referer === "string" ? options.referer : "";
    bridge.play(media.url, title, allowHttp, referer);
    return { accepted: true, format: media.format, url: media.url };
  },
  pause() { getNativeBridge()?.pause?.(); },
  resume() { getNativeBridge()?.resume?.(); },
  seekTo(positionMs) { getNativeBridge()?.seekTo?.(Number(positionMs) || 0); },
  setVolume(volume) {
    const normalized = Math.max(0, Math.min(1, Number(volume) || 0));
    getNativeBridge()?.setVolume?.(normalized);
  },
  setDisplaySettings(aspectRatio = "screen", resolution = "1920x1080") {
    const resolutions = {
      "1280x720": [1280, 720],
      "1920x1080": [1920, 1080],
      "1366x768": [1366, 768],
      "2560x1440": [2560, 1440]
    };
    const [width, height] = resolutions[resolution] || resolutions["1920x1080"];
    getNativeBridge()?.setDisplaySettings?.(String(aspectRatio), width, height);
    return { aspectRatio: String(aspectRatio), width, height };
  },
  close() { getNativeBridge()?.close?.(); }
};

window.dispatchEvent(new CustomEvent("warisatAndroidMediaReady"));
