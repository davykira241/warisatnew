package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertEquals;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public final class WarisatNativeAdblockTest {
    @Test
    public void initializeRestoresTheGlobalRequestInterceptorAfterClosingOldEngine() {
        WarisatNativeAdblock filter = new WarisatNativeAdblock();
        assertTrue(WarisatNativeAdblock.isActiveInstanceForTesting(filter));

        // The native library is not required for this lifecycle regression test.
        // Even when initialization reports unavailable JNI, the request hook must
        // still point at the live instance rather than a stale/null reference.
        filter.initialize("[]", "[]", "[]");
        assertTrue(WarisatNativeAdblock.isActiveInstanceForTesting(filter));

        filter.close();
        assertFalse(WarisatNativeAdblock.isActiveInstanceForTesting(filter));
    }
    @Test
    public void releaseFreesEnginesButKeepsTheRequestInterceptorRegisteredAndDisabled() {
        WarisatNativeAdblock filter = new WarisatNativeAdblock();
        filter.setProtectionOptions(true, true);

        filter.release();

        assertTrue(WarisatNativeAdblock.isActiveInstanceForTesting(filter));
        assertTrue(filter.areProtectionOptionsDisabledForTesting());
    }

    @Test
    public void blocksKnownAdvertisingHostsAndTheirSubdomains() {
        assertTrue(WarisatNativeAdblock.isKnownAdHostForTesting("doubleclick.net"));
        assertTrue(WarisatNativeAdblock.isKnownAdHostForTesting("secure.adsrvr.org"));
        assertTrue(WarisatNativeAdblock.isKnownAdHostForTesting("pagead2.googlesyndication.com"));
        assertFalse(WarisatNativeAdblock.isKnownAdHostForTesting("google.com"));
        assertFalse(WarisatNativeAdblock.isKnownAdHostForTesting("french-stream.net"));
    }

    private static Map<String, String> singleHeader(String name, String value) {
        Map<String, String> headers = new HashMap<>();
        headers.put(name, value);
        return headers;
    }

    @Test
    public void protectsHlsAndRangeMediaEvenWhenWebViewReportsXhr() {
        assertTrue(WarisatNativeAdblock.isLikelyMediaRequestForTesting("https://cdn.example.test/film/index.m3u8", new HashMap<>(), "xmlhttprequest"));
        assertTrue(WarisatNativeAdblock.isLikelyMediaRequestForTesting("https://cdn.example.test/film/segment", singleHeader("Range", "bytes=0-"), "xmlhttprequest"));
        assertTrue(WarisatNativeAdblock.isLikelyMediaRequestForTesting("https://cdn.example.test/film", singleHeader("Accept", "video/mp4"), "xmlhttprequest"));
        assertFalse(WarisatNativeAdblock.isLikelyMediaRequestForTesting("https://ads.example.test/pixel", singleHeader("Accept", "image/gif"), "image"));
    }

    @Test
    public void classifiesHtmlSubframesAsSubdocuments() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Accept", "text/html,application/xhtml+xml");
        assertEquals("document", WarisatNativeAdblock.resolveRequestTypeForTesting(true, headers));
        assertEquals("subdocument", WarisatNativeAdblock.resolveRequestTypeForTesting(false, headers));
    }

    @Test
    public void usesPageUrlWhenRefererHeaderIsMissing() {
        Map<String, String> headers = new HashMap<>();
        assertEquals(
            "https://french-stream.net/watch",
            WarisatNativeAdblock.resolveRequestSourceForTesting(headers, "https://french-stream.net/watch")
        );
        headers.put("Referer", "https://player.example/embed");
        assertEquals(
            "https://player.example/embed",
            WarisatNativeAdblock.resolveRequestSourceForTesting(headers, "https://french-stream.net/watch")
        );
    }


    @Test
    public void dnsAiOnlyAcceptsConservativeThirdPartyResourceTypesAndExactDomainNames() {
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("script"));
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("image"));
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("xmlhttprequest"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("media"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("document"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("subdocument"));
        assertTrue(WarisatDnsAiPolicy.isValidDomainForTesting("ads.example.test"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("127.0.0.1"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("localhost"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("https://ads.example.test/path"));
    }

}
