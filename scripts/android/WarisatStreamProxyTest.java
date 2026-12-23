package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class WarisatStreamProxyTest {
    @Test
    public void acceptsOnlyExactSocksCredentials() {
        assertTrue(WarisatStreamProxy.constantTimeMatches("warisat", "warisat"));
        assertTrue(WarisatStreamProxy.constantTimeMatches("session-token", "session-token"));
        assertFalse(WarisatStreamProxy.constantTimeMatches("warisat", "Warisat"));
        assertFalse(WarisatStreamProxy.constantTimeMatches("session-token", "other-token"));
        assertFalse(WarisatStreamProxy.constantTimeMatches("session-token", null));
        assertFalse(WarisatStreamProxy.constantTimeMatches(null, "session-token"));
    }
}
