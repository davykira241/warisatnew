package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class WarisatDnsAiPolicyTest {
    @Test
    public void automaticBanEvidenceOnlyUsesThirdPartyAdResourceTypes() {
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("script"));
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("image"));
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("stylesheet"));
        assertTrue(WarisatDnsAiPolicy.isEligibleRequestType("xmlhttprequest"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("media"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("document"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("subdocument"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("font"));
        assertFalse(WarisatDnsAiPolicy.isEligibleRequestType("object"));
    }

    @Test
    public void domainValidationRejectsAddressesAndUrlSyntax() {
        assertTrue(WarisatDnsAiPolicy.isValidDomainForTesting("ads.example.test"));
        assertTrue(WarisatDnsAiPolicy.isValidDomainForTesting("tracker.exämple.test"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("127.0.0.1"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("localhost"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("https://ads.example.test/path"));
        assertFalse(WarisatDnsAiPolicy.isValidDomainForTesting("bad host.example"));
    }
}