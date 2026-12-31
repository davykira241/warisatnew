const OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

function buildOfflineAccessRecord(profile, now = Date.now()) {
    if (!profile || typeof profile !== 'object') return null;
    const userId = String(profile.userId || profile.id || '').trim();
    const email = String(profile.email || '').trim().toLowerCase();
    const isAdmin = profile.isAdmin === true;

    if (
        !userId ||
        userId.length > 128 ||
        !/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email) ||
        profile.blocked === true
    ) {
        return null;
    }

    // An administrator is verified by Supabase app_metadata before the UI calls
    // this function. Admin access has a short local grace window, not a subscription expiry.
    if (isAdmin) {
        return {
            version: 1,
            userId,
            email,
            isAdmin: true,
            expiresAt: Number.MAX_SAFE_INTEGER,
            verifiedAt: now
        };
    }

    const rawExpiresAt = profile.expiresAt;
    let expiresAt = Number(rawExpiresAt);
    if (!Number.isFinite(expiresAt) && typeof rawExpiresAt === 'string') {
        expiresAt = Date.parse(rawExpiresAt);
    } else if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt < 1e12) {
        // Accepter les timestamps Unix en secondes, puis stocker des millisecondes.
        expiresAt *= 1000;
    }
    if (rawExpiresAt instanceof Date) expiresAt = rawExpiresAt.getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;

    return {
        version: 1,
        userId,
        email,
        expiresAt,
        verifiedAt: now
    };
}

function validateOfflineAccessRecord(record, now = Date.now()) {
    if (!record || typeof record !== 'object' || record.version !== 1) {
        return { allowed: false, reason: 'missing-or-invalid' };
    }
    const userId = typeof record.userId === 'string' ? record.userId : '';
    const email = typeof record.email === 'string' ? record.email : '';
    const expiresAt = Number(record.expiresAt);
    const verifiedAt = Number(record.verifiedAt);
    const isAdmin = record.isAdmin === true;
    if (
        !userId ||
        userId.length > 128 ||
        !/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email) ||
        !Number.isFinite(expiresAt) ||
        !Number.isFinite(verifiedAt) ||
        (!isAdmin && expiresAt <= now)
    ) {
        return { allowed: false, reason: 'missing-or-invalid' };
    }
    if (verifiedAt > now + MAX_CLOCK_SKEW_MS) {
        return { allowed: false, reason: 'clock-invalid' };
    }
    if (!isAdmin && expiresAt <= now) {
        return { allowed: false, reason: 'subscription-expired' };
    }

    const offlineUntil = isAdmin
        ? verifiedAt + OFFLINE_GRACE_MS
        : Math.min(expiresAt, verifiedAt + OFFLINE_GRACE_MS);
    if (offlineUntil <= now) return { allowed: false, reason: 'offline-grace-expired' };
    return {
        allowed: true,
        userId,
        email,
        ...(isAdmin ? { isAdmin: true } : {}),
        expiresAt,
        verifiedAt,
        offlineUntil,
        remainingMs: offlineUntil - now
    };
}

module.exports = {
    OFFLINE_GRACE_MS,
    MAX_CLOCK_SKEW_MS,
    buildOfflineAccessRecord,
    validateOfflineAccessRecord
};
