import test from "node:test";
import assert from "node:assert/strict";
import { resolveAndroidMediaUrl } from "./media-url-policy.mjs";

test("detects HLS manifests even when the URL has query parameters", () => {
  const media = resolveAndroidMediaUrl("https://cdn.example/live.m3u8?token=abc");
  assert.equal(media.format, "hls");
  assert.equal(media.mimeType, "application/x-mpegURL");
});

test("detects DASH manifests", () => {
  const media = resolveAndroidMediaUrl("https://cdn.example/movie.mpd?session=xyz");
  assert.equal(media.format, "dash");
  assert.equal(media.mimeType, "application/dash+xml");
});

test("detects progressive MP4", () => {
  assert.equal(resolveAndroidMediaUrl("https://cdn.example/movie.mp4").format, "mp4");
});

test("allows unknown HTTP media extensions for Media3 auto-detection", () => {
  assert.deepEqual(resolveAndroidMediaUrl("https://cdn.example/video.webm"), {
    url: "https://cdn.example/video.webm", mimeType: null, format: "auto"
  });
});

test("rejects non-HTTP schemes", () => {
  assert.throws(() => resolveAndroidMediaUrl("file:///sdcard/movie.mp4"), /HTTP ou HTTPS/);
  assert.throws(() => resolveAndroidMediaUrl("javascript:alert(1)"), /HTTP ou HTTPS/);
});

test("rejects malformed and empty URLs", () => {
  assert.throws(() => resolveAndroidMediaUrl(""), /manquante/);
  assert.throws(() => resolveAndroidMediaUrl("not a url"), /invalide/);
});
