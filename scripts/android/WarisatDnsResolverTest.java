package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.InetAddress;
import java.util.Collections;

import org.junit.Test;

public final class WarisatDnsResolverTest {
    private static InetAddress address(String value) throws Exception {
        return InetAddress.getByName(value);
    }

    @Test
    public void rejectsPrivateAndLocalIpv4Ranges() throws Exception {
        String[] blocked = {
            "0.0.0.1", "10.10.10.10", "127.0.0.1", "169.254.1.1",
            "172.16.0.1", "172.31.255.254", "192.168.1.254",
            "100.64.0.1", "198.18.0.1", "192.0.2.1",
            "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255"
        };
        for (String value : blocked) {
            assertFalse("Address must be blocked: " + value,
                WarisatDnsResolver.isPublicAddress(address(value)));
        }
    }

    @Test
    public void alwaysUsesWarisatDnsForTopLevelNavigations() {
        // A WebView/Chromium lookup can fail even when Java's Android resolver succeeds.
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("https", "GET", true, true));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("http", "GET", true, true));

        // Subresources keep native networking when Android DNS resolves successfully.
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("http", "GET", false, true));

        // Unresolved HTTP(S) subresources still use WariSat DNS.
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("https", "GET", false, false));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("http", "GET", false, false));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("https", "HEAD", false, false));

        // Do not proxy unsupported methods or non-web schemes.
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("https", "POST", true, false));
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("file", "GET", true, false));
    }

    @Test
    public void retriesOnlyTransientMediaFailuresOrCookieChallengesOnce() {
        assertTrue(WarisatStreamProxy.shouldRetryMediaResponse(503, false, 0));
        assertTrue(WarisatStreamProxy.shouldRetryMediaResponse(429, false, 0));
        assertTrue(WarisatStreamProxy.shouldRetryMediaResponse(408, false, 0));
        assertTrue(WarisatStreamProxy.shouldRetryMediaResponse(403, true, 0));
        assertTrue(WarisatStreamProxy.shouldRetryMediaResponse(401, true, 0));

        assertFalse(WarisatStreamProxy.shouldRetryMediaResponse(403, false, 0));
        assertFalse(WarisatStreamProxy.shouldRetryMediaResponse(404, true, 0));
        assertFalse(WarisatStreamProxy.shouldRetryMediaResponse(503, false, 1));
    }

    @Test
    public void positiveDnsCacheEntriesExpireAndRequireResolvedAddresses() throws Exception {
        WarisatDnsResolver.DnsCacheEntry fresh = new WarisatDnsResolver.DnsCacheEntry(
            Collections.singletonList(address("8.8.8.8")), 1000L);
        assertTrue(WarisatDnsResolver.isDnsCacheEntryValid(fresh, 999L));
        assertFalse(WarisatDnsResolver.isDnsCacheEntryValid(fresh, 1000L));

        WarisatDnsResolver.DnsCacheEntry empty = new WarisatDnsResolver.DnsCacheEntry(
            Collections.emptyList(), 2000L);
        assertFalse(WarisatDnsResolver.isDnsCacheEntryValid(empty, 1000L));
        assertFalse(WarisatDnsResolver.isDnsCacheEntryValid(null, 1000L));
    }

    @Test
    public void acceptsKnownPublicIpv4AndIpv6Ranges() throws Exception {
        String[] allowed = {
            "8.8.8.8", "1.1.1.1", "9.9.9.9",
            "2606:4700:4700::1111", "2001:4860:4860::8888"
        };
        for (String value : allowed) {
            assertTrue("Address should be public: " + value,
                WarisatDnsResolver.isPublicAddress(address(value)));
        }
    }

    @Test
    public void rejectsLoopbackLinkLocalUniqueLocalAndReservedIpv6() throws Exception {
        String[] blocked = {
            "::", "::1", "fe80::1", "fc00::1", "fd12:3456::1",
            "ff02::1", "2001:db8::1", "2001:2::1", "2001:20::1",
            "2002::1", "::ffff:192.168.1.1", "::ffff:127.0.0.1"
        };
        for (String value : blocked) {
            assertFalse("Address must be blocked: " + value,
                WarisatDnsResolver.isPublicAddress(address(value)));
        }
    }
}
