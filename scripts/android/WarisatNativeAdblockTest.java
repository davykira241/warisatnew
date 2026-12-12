package ee.forgr.capacitor_inappbrowser;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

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
}
