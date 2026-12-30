const WEBVIEW_HOOK_MARKER = "WARISAT_BRAVE_REQUEST_FILTER_V1";
const WEBVIEW_METHOD_ANCHOR =
    "public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {";

function patchWebViewDialog(source) {
    if (typeof source !== "string" || !source) {
        throw new Error("WebViewDialog.java est vide ou illisible.");
    }
    if (source.includes(WEBVIEW_HOOK_MARKER)) return source;

    const anchorIndex = source.indexOf(WEBVIEW_METHOD_ANCHOR);
    if (anchorIndex < 0 || source.indexOf(WEBVIEW_METHOD_ANCHOR, anchorIndex + 1) >= 0) {
        throw new Error("Point d’insertion shouldInterceptRequest introuvable ou ambigu dans WebViewDialog.java.");
    }

    const hook = `
                    // ${WEBVIEW_HOOK_MARKER}
                    // The main Films WebView and its popup WebViews share this
                    // process-wide native filter. It remains inert outside Films.
                    if (WarisatNativeAdblock.shouldBlockRequest(request, null, view.getContext())) {
                        Map<String, String> blockedHeaders = new HashMap<>();
                        blockedHeaders.put("Cache-Control", "no-store");
                        return new WebResourceResponse(
                            "text/plain",
                            "UTF-8",
                            403,
                            "Blocked by WariSat",
                            blockedHeaders,
                            new ByteArrayInputStream(new byte[0])
                        );
                    }
`;

    const insertionPoint = anchorIndex + WEBVIEW_METHOD_ANCHOR.length;
    return source.slice(0, insertionPoint) + hook + source.slice(insertionPoint);
}

module.exports = { WEBVIEW_HOOK_MARKER, patchWebViewDialog };
