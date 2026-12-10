import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBraveRequestType,
  getBraveRequestSource
} from "./brave-request-classifier.mjs";

test("maps document and iframe fetch destinations to Brave request types", () => {
  assert.equal(classifyBraveRequestType({ headers: { "Sec-Fetch-Dest": "document" } }), "document");
  assert.equal(classifyBraveRequestType({ headers: { "Sec-Fetch-Dest": "iframe" } }), "subdocument");
});

test("maps normal web resources including scripts, styles, images and media", () => {
  assert.equal(classifyBraveRequestType({ headers: { "sec-fetch-dest": "script" } }), "script");
  assert.equal(classifyBraveRequestType({ headers: { "sec-fetch-dest": "style" } }), "stylesheet");
  assert.equal(classifyBraveRequestType({ headers: { "sec-fetch-dest": "image" } }), "image");
  assert.equal(classifyBraveRequestType({ headers: { "sec-fetch-dest": "video" } }), "media");
});

test("classifies fetch and XHR calls as xmlhttprequest", () => {
  assert.equal(
    classifyBraveRequestType({ method: "GET", headers: { "sec-fetch-dest": "empty", accept: "application/json" } }),
    "xmlhttprequest"
  );
});

test("uses the navigation mode when a browser omits Sec-Fetch-Dest", () => {
  assert.equal(
    classifyBraveRequestType({ headers: { "sec-fetch-mode": "navigate", accept: "text/html" } }),
    "document"
  );
});

test("uses Referer as the source page and falls back to the active page", () => {
  assert.equal(
    getBraveRequestSource({ headers: { Referer: "https://catalog.example/watch" } }, "https://fallback.example/"),
    "https://catalog.example/watch"
  );
  assert.equal(getBraveRequestSource({ headers: {} }, "https://fallback.example/"), "https://fallback.example/");
});
