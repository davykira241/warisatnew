const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWireGuardConfig } = require('./wireguard-config.cjs');

const PRIVATE_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const PUBLIC_KEY = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';

test('parses a valid WireGuard configuration without exposing private data', () => {
    const result = parseWireGuardConfig(`
[Interface]
PrivateKey = ${PRIVATE_KEY}
Address = 10.8.0.2/32
DNS = 1.1.1.1, 1.0.0.1

[Peer]
PublicKey = ${PUBLIC_KEY}
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = vpn.example.org:51820
PersistentKeepalive = 25
`);

    assert.equal(result.server.address[0], '10.8.0.2/32');
    assert.equal(result.server.dns.length, 2);
    assert.equal(result.server.endpoint, 'vpn.example.org:51820');
    assert.equal(result.server.persistentKeepalive, 25);
    assert.equal('privateKey' in result.server, false);
    assert.equal(result.server.publicKey, PUBLIC_KEY);
});

test('rejects missing or invalid WireGuard fields', () => {
    assert.throws(
        () => parseWireGuardConfig('[Interface]\nAddress = 10.8.0.2/32\n'),
        /PrivateKey est requis/
    );
    assert.throws(
        () => parseWireGuardConfig(`
[Interface]
PrivateKey = invalid
Address = 10.8.0.2/32
[Peer]
PublicKey = ${PUBLIC_KEY}
AllowedIPs = 0.0.0.0/0
Endpoint = vpn.example.org:51820
`),
        /PrivateKey est invalide/
    );
});
