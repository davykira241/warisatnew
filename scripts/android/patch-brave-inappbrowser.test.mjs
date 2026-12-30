import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  WEBVIEW_HOOK_MARKER,
  patchWebViewDialog
} = require("./patch-brave-inappbrowser.cjs");

test("injects the native Brave request filter into the InAppBrowser WebViewClient hook", () => {
  const source = `
public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
    if (shouldUseNativeProxy()) return proxyRequest(request);
    return interceptBundledAssetRequest(request);
}
`;
  const patched = patchWebViewDialog(source);
  assert.ok(patched.includes(WEBVIEW_HOOK_MARKER));
  assert.ok(patched.indexOf(WEBVIEW_HOOK_MARKER) < patched.indexOf("if (shouldUseNativeProxy())"));
  assert.ok(patched.includes("WarisatNativeAdblock.shouldBlockRequest(request, null, view.getContext())"));
  assert.ok(patched.includes("403"));
});

test("native Brave WebView integration patch is idempotent", () => {
  const source = `
public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
    return null;
}
`;
  const once = patchWebViewDialog(source);
  const twice = patchWebViewDialog(once);
  assert.equal(twice, once);
});
