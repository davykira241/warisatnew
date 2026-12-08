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

test("native DNS transport remains active when ad blocking is disabled", () => {
  const rules = buildAndroidAdblockRules(false);
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0], { urlRegex: "^https?://.*$", action: "continue" });
});

test("native adblock keeps the catch-all continue rule after all blocking rules", () => {
  const rules = buildAndroidAdblockRules(true);
  assert.ok(rules.length > 20);
  assert.deepEqual(rules.at(-1), { urlRegex: "^https?://.*$", action: "continue" });
  assert.ok(rules.slice(0, -1).every(rule => rule.action === "cancel"));
});

test("native adblock blocks known advertising hosts without blocking unrelated video hosts", () => {
  const rules = buildAndroidAdblockRules(true).filter(rule => rule.action === "cancel");
  const isBlocked = url => rules.some(rule => new RegExp(rule.urlRegex, "i").test(url));
  assert.equal(isBlocked("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"), true);
  assert.equal(isBlocked("https://x.mgid.com/pop"), true);
  assert.equal(isBlocked("https://cdn.video-example.net/player.m3u8"), false);
  assert.equal(isBlocked("https://notdoubleclick.net/"), false);
});
