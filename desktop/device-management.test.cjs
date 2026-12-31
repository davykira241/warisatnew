'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const transferSql = fs.readFileSync(path.join(root, 'supabase/device-primary-transfer.sql'), 'utf8');
const sessionsSql = fs.readFileSync(path.join(root, 'supabase/device-sessions.sql'), 'utf8');

test('the current native device can explicitly request the primary role', () => {
    assert.ok(html.includes("supabaseClient.rpc('transfer_warisat_primary_device'"));
    assert.ok(html.includes("promote.textContent = 'Définir principal'"));
    assert.ok(html.includes("p_device_id: getWarisatDeviceId()"));
    assert.ok(html.includes("await loadDeviceSessions('device-sessions-list')"));
});

test('primary transfer requires a recent sign-in and an active matching native session', () => {
    assert.ok(transferSql.includes("auth.jwt() ->> 'auth_time'"));
    assert.ok(transferSql.includes("interval '15 minutes'"));
    assert.ok(transferSql.includes("session_row.auth_session_id = v_auth_session_id"));
    assert.ok(transferSql.includes("session_row.device_id = p_device_id"));
    assert.ok(transferSql.includes("session_row.platform"));
    assert.ok(transferSql.includes("('android', 'windows', 'macos', 'linux')"));
    assert.ok(transferSql.includes("set is_primary = false"));
    assert.ok(transferSql.includes("set is_primary = true"));
    assert.ok(transferSql.includes("grant execute on function public.transfer_warisat_primary_device(uuid) to authenticated"));
});

test('remote disconnection remains restricted to the current primary device', () => {
    assert.ok(html.includes("supabaseClient.rpc('revoke_warisat_device'"));
    assert.ok(sessionsSql.includes("Only the primary WariSat device can remotely disconnect other devices."));
    assert.ok(sessionsSql.includes("primary_row.auth_session_id = v_auth_session_id"));
});
