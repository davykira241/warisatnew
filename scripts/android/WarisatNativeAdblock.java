package __PACKAGE_NAME__;

import android.webkit.JavascriptInterface;
import org.json.JSONObject;

public final class WarisatNativeAdblock {
    private static final boolean LIBRARY_LOADED;

    static {
        boolean loaded;
        try {
            System.loadLibrary("warisat_brave_adblock");
            loaded = true;
        } catch (Throwable error) {
            loaded = false;
        }
        LIBRARY_LOADED = loaded;
    }

    private long adsHandle;
    private long trackersHandle;
    private String lastError;

    private static native long nativeCreateEngine(String filterListsJson, String resourcesJson);
    private static native String nativeCheck(long handle, String url, String sourceUrl, String requestType, String method);
    private static native String nativeCosmeticResources(long handle, String pageUrl);
    private static native String nativeHiddenClassIdSelectors(long handle, String classesJson, String idsJson, String exceptionsJson);
    private static native void nativeDestroyEngine(long handle);
    private static native boolean nativeLibraryAvailable();

    @JavascriptInterface
    public synchronized String initialize(String adsFiltersJson, String trackerFiltersJson, String resourcesJson) {
        close();
        if (!LIBRARY_LOADED) {
            lastError = "La bibliothèque native Brave n'a pas été chargée.";
            return status(false);
        }

        try {
            String resources = resourcesJson == null || resourcesJson.isEmpty() ? "[]" : resourcesJson;
            if (adsFiltersJson != null && !adsFiltersJson.trim().isEmpty() && !"[]".equals(adsFiltersJson.trim())) {
                adsHandle = nativeCreateEngine(adsFiltersJson, resources);
                if (adsHandle == 0) throw new IllegalStateException("Impossible de construire le moteur Brave publicités.");
            }
            if (trackerFiltersJson != null && !trackerFiltersJson.trim().isEmpty() && !"[]".equals(trackerFiltersJson.trim())) {
                trackersHandle = nativeCreateEngine(trackerFiltersJson, resources);
                if (trackersHandle == 0) throw new IllegalStateException("Impossible de construire le moteur Brave anti-tracking.");
            }
            boolean adsReady = adsHandle != 0;
            boolean trackersReady = trackersHandle != 0;
            if (!adsReady && !trackersReady) throw new IllegalStateException("Aucune catégorie de filtres Brave n'a pu être construite.");
            lastError = null;
            JSONObject result = new JSONObject();
            result.put("ready", true);
            result.put("categoryReady", new JSONObject().put("ads", adsReady).put("trackers", trackersReady));
            result.put("error", JSONObject.NULL);
            return result.toString();
        } catch (Throwable error) {
            lastError = error.getMessage() == null ? error.toString() : error.getMessage();
            closeHandles();
            return status(false);
        }
    }

    @JavascriptInterface
    public synchronized String check(String category, String url, String sourceUrl, String requestType, String method) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "{\"shouldBlock\":false,\"rewrittenUrl\":null,\"error\":\"engine-not-ready\"}";
        try {
            return nativeCheck(handle, url, sourceUrl, requestType, method);
        } catch (Throwable error) {
            return "{\"shouldBlock\":false,\"rewrittenUrl\":null,\"error\":\"native-check-failed\"}";
        }
    }

    @JavascriptInterface
    public synchronized String cosmeticResources(String category, String pageUrl) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "{\"hideSelectors\":[],\"proceduralActions\":[],\"exceptions\":[],\"injectedScript\":\"\",\"generichide\":false}";
        try {
            return nativeCosmeticResources(handle, pageUrl);
        } catch (Throwable error) {
            return "{\"hideSelectors\":[],\"proceduralActions\":[],\"exceptions\":[],\"injectedScript\":\"\",\"generichide\":false}";
        }
    }

    @JavascriptInterface
    public synchronized String hiddenClassIdSelectors(String category, String classesJson, String idsJson, String exceptionsJson) {
        long handle = "trackers".equals(category) ? trackersHandle : adsHandle;
        if (handle == 0) return "[]";
        try {
            return nativeHiddenClassIdSelectors(handle, classesJson, idsJson, exceptionsJson);
        } catch (Throwable error) {
            return "[]";
        }
    }

    @JavascriptInterface
    public synchronized String getStatus() {
        return status(adsHandle != 0 || trackersHandle != 0);
    }

    private String status(boolean ready) {
        try {
            JSONObject result = new JSONObject();
            result.put("ready", ready);
            result.put("categoryReady", new JSONObject().put("ads", adsHandle != 0).put("trackers", trackersHandle != 0));
            result.put("error", lastError == null ? JSONObject.NULL : lastError);
            result.put("nativeLibraryLoaded", LIBRARY_LOADED);
            return result.toString();
        } catch (Exception ignored) {
            return "{\"ready\":false,\"categoryReady\":{\"ads\":false,\"trackers\":false}}";
        }
    }

    private void closeHandles() {
        if (adsHandle != 0) {
            nativeDestroyEngine(adsHandle);
            adsHandle = 0;
        }
        if (trackersHandle != 0) {
            nativeDestroyEngine(trackersHandle);
            trackersHandle = 0;
        }
    }

    public synchronized void close() {
        if (LIBRARY_LOADED) closeHandles();
    }
}
