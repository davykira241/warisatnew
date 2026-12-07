const MIME_TYPES = Object.freeze({
  hls: "application/x-mpegURL",
  dash: "application/dash+xml",
  mp4: "video/mp4"
});

export function resolveAndroidMediaUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new TypeError("Adresse média manquante.");
  }
  let parsed;
  try { parsed = new URL(rawUrl.trim()); }
  catch { throw new TypeError("Adresse média invalide."); }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TypeError("Le lecteur natif accepte uniquement HTTP ou HTTPS.");
  }
  const pathname = parsed.pathname.toLowerCase();
  let mimeType = null;
  let format = "auto";
  if (pathname.endsWith(".m3u8")) { mimeType = MIME_TYPES.hls; format = "hls"; }
  else if (pathname.endsWith(".mpd")) { mimeType = MIME_TYPES.dash; format = "dash"; }
  else if (pathname.endsWith(".mp4") || pathname.endsWith(".m4v")) { mimeType = MIME_TYPES.mp4; format = "mp4"; }
  return { url: parsed.href, mimeType, format };
}

export { MIME_TYPES };
