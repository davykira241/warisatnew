package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.InetAddress;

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
    public void routesOnlyEligibleWebViewRequestsThroughDnsFallback() {
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("https", "GET", true, true));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("https", "GET", true, false));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("http", "GET", false, false));
        assertTrue(WarisatStreamProxy.shouldAttemptDnsFallback("https", "HEAD", false, false));
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("https", "GET", false, true));
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("https", "POST", true, false));
        assertFalse(WarisatStreamProxy.shouldAttemptDnsFallback("file", "GET", true, false));
    }

    @Test
    public void dnsGuardBlocksAreTerminalButServerFailuresCanUseFallback() {
        assertTrue(WarisatDnsResolver.isTerminalDnsGuardRcodeForTesting(3));
        assertTrue(WarisatDnsResolver.isTerminalDnsGuardRcodeForTesting(5));
        assertFalse(WarisatDnsResolver.isTerminalDnsGuardRcodeForTesting(2));
        assertFalse(WarisatDnsResolver.isTerminalDnsGuardRcodeForTesting(0));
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
