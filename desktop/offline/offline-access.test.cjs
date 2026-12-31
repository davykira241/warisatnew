const test = require('node:test');
const assert = require('node:assert/strict');
const {
    OFFLINE_GRACE_MS,
    buildOfflineAccessRecord,
    validateOfflineAccessRecord
} = require('./offline-access.cjs');

test('creates a local offline access record only for an active non-admin subscription', () => {
    const now = Date.now();
    const record = buildOfflineAccessRecord({
        id: 'user-123',
        email: 'viewer@example.com',
        expiresAt: now + 7 * 24 * 60 * 60 * 1000,
        blocked: false
    }, now);
    assert.equal(record.version, 1);
    assert.equal(record.userId, 'user-123');
    assert.equal(record.verifiedAt, now);
    assert.equal(validateOfflineAccessRecord(record, now).allowed, true);
    assert.equal(buildOfflineAccessRecord({ ...record, blocked: true }, now), null);
    assert.equal(buildOfflineAccessRecord({ ...record, isAdmin: true }, now), null);
});

test('limits offline entitlement to the 24-hour grace window and subscription expiry', () => {
    const now = Date.now();
    const record = buildOfflineAccessRecord({
        id: 'user-123',
        email: 'viewer@example.com',
        expiresAt: now + 10 * OFFLINE_GRACE_MS
    }, now);
    assert.equal(validateOfflineAccessRecord(record, now + OFFLINE_GRACE_MS - 1).allowed, true);
    assert.equal(validateOfflineAccessRecord(record, now + OFFLINE_GRACE_MS + 1).reason, 'offline-grace-expired');

    const shortSubscription = buildOfflineAccessRecord({
        id: 'user-123',
        email: 'viewer@example.com',
        expiresAt: now + 60 * 60 * 1000
    }, now);
    assert.equal(validateOfflineAccessRecord(shortSubscription, now + 60 * 60 * 1000).reason, 'subscription-expired');
});

test('rejects future timestamps, invalid identities and missing records', () => {
    const now = Date.now();
    const valid = buildOfflineAccessRecord({
        id: 'user-123',
        email: 'viewer@example.com',
        expiresAt: now + OFFLINE_GRACE_MS
    }, now);
    assert.equal(validateOfflineAccessRecord(null, now).allowed, false);
    assert.equal(validateOfflineAccessRecord({ ...valid, email: 'not-an-email' }, now).allowed, false);
    assert.equal(validateOfflineAccessRecord({ ...valid, verifiedAt: now + 10 * 60 * 1000 }, now).reason, 'clock-invalid');
});
