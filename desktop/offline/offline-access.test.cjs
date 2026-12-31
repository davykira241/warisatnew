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
    assert.equal(buildOfflineAccessRecord({ ...record, isAdmin: true }, now).isAdmin, true);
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


test('accepts ISO date subscription expiry values returned by authentication profiles', () => {
    const now = Date.now();
    const expiryIso = new Date(now + 2 * OFFLINE_GRACE_MS).toISOString();
    const record = buildOfflineAccessRecord({
        id: 'user-iso',
        email: 'viewer@example.com',
        expiresAt: expiryIso
    }, now);

    assert.equal(record.expiresAt, Date.parse(expiryIso));
    assert.equal(validateOfflineAccessRecord(record, now).allowed, true);
});

test('normalizes a Unix-seconds subscription expiry into milliseconds', () => {
    const now = Date.now();
    const expirySeconds = Math.floor((now + OFFLINE_GRACE_MS) / 1000);
    const record = buildOfflineAccessRecord({
        id: 'user-seconds',
        email: 'viewer@example.com',
        expiresAt: expirySeconds
    }, now);

    assert.equal(record.expiresAt, expirySeconds * 1000);
    assert.equal(validateOfflineAccessRecord(record, now).allowed, true);
});


test('grants a verified administrator a 24-hour offline window without a subscription expiry', () => {
    const now = Date.now();
    const record = buildOfflineAccessRecord({
        id: 'admin-123',
        email: 'admin@example.com',
        isAdmin: true
    }, now);

    assert.equal(record.isAdmin, true);
    assert.equal(record.expiresAt, Number.MAX_SAFE_INTEGER);
    assert.equal(validateOfflineAccessRecord(record, now).allowed, true);
    assert.equal(
        validateOfflineAccessRecord(record, now + OFFLINE_GRACE_MS - 1).allowed,
        true
    );
    assert.equal(
        validateOfflineAccessRecord(record, now + OFFLINE_GRACE_MS + 1).reason,
        'offline-grace-expired'
    );
    assert.equal(buildOfflineAccessRecord({
        id: 'admin-123',
        email: 'admin@example.com',
        isAdmin: true,
        blocked: true
    }, now), null);
});
