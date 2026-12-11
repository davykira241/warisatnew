import test from "node:test";
import assert from "node:assert/strict";
import { classifyAndroidPopup, buildAndroidAdblockRules } from "./popup-policy.mjs";

test("keeps a same-origin player popup inside WariSat", () => {
  assert.deepEqual(
    classifyAndroidPopup("/watch/player?id=42", "https://catalog.example/"),
    { action: "allow-in-app", url: "https://catalog.example/watch/player?id=42", external: false }
  );
});

test("allows a legitimate cross-origin video host inside WariSat", () => {
  assert.deepEqual(
    classifyAndroidPopup("https://video-cdn.example/embed/42", "https://catalog.example/"),
    { action: "allow-in-app", url: "https://video-cdn.example/embed/42", external: true }
  );
});

test("blocks known advertising hosts and their subdomains", () => {
  assert.equal(classifyAndroidPopup("https://x.doubleclick.net/serve", "https://catalog.example/").action, "block");
  assert.equal(classifyAndroidPopup("https://www.taboola.com/click", "https://catalog.example/").reason, "known-advertising-host");
});

test("keeps about:blank available for scripted player bootstrapping", () => {
  assert.equal(classifyAndroidPopup("about:blank", "https://catalog.example/").action, "allow-transient");
});

test("rejects unsafe URI schemes", () => {
  assert.equal(classifyAndroidPopup("intent://open#Intent;scheme=foo;end", "https://catalog.example/").action, "block");
});

test("defers popups whose URL is not available yet", () => {
  assert.equal(classifyAndroidPopup("", "https://catalog.example/").action, "defer");
});

test("popup policy never enables the Android full-request proxy", () => {
  assert.deepEqual(buildAndroidAdblockRules(false), []);
  assert.deepEqual(buildAndroidAdblockRules(true), []);
});
