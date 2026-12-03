const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { VpnManager } = require('./vpn-manager.cjs');

const SERVER_ID = '0123456789abcdef';
const VALID_CONFIG = `[Interface]
PrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
Address = 10.8.0.2/32

[Peer]
PublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=
AllowedIPs = 0.0.0.0/0
Endpoint = vpn.example.org:51820
`;

async function createManager() {
    const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-vpn-test-'));
    const manager = new VpnManager({
        app: {
            getPath: () => userData,
            isPackaged: false,
            getAppPath: () => userData
        }
    });
    manager.servers = [{
        id: SERVER_ID,
        name: 'Test VPN',
        endpoint: 'vpn.example.org:51820',
        dns: []
    }];
    manager.refreshPublicIp = async () => {};
    return { manager, cleanup: () => fs.rm(userData, { recursive: true, force: true }) };
}

test('a failed connection refreshes status and does not leave the manager connecting', async () => {
    const { manager, cleanup } = await createManager();
    manager.runHelper = async action => {
        if (action === 'connect') throw new Error('Connexion refusée.');
        return { services: [] };
    };

    try {
        await assert.rejects(manager.connect(SERVER_ID), /Connexion refusée/);
        assert.equal(manager.getStatus().state, 'disconnected');
        assert.equal(manager.getStatus().error, null);
    } finally {
        await cleanup();
    }
});

test('a failed disconnection refreshes status and preserves the active tunnel state', async () => {
    const { manager, cleanup } = await createManager();
    manager.activeServerId = SERVER_ID;
    manager.runHelper = async action => {
        if (action === 'disconnect') throw new Error('Arrêt refusé.');
        return { services: [{ id: SERVER_ID, state: 'running' }] };
    };

    try {
        await assert.rejects(manager.disconnect(), /Arrêt refusé/);
        assert.equal(manager.getStatus().state, 'connected');
        assert.equal(manager.getStatus().activeServerId, SERVER_ID);
    } finally {
        await cleanup();
    }
});

test('a failed import removes the temporary plaintext configuration', async () => {
    const { manager, cleanup } = await createManager();
    const sourcePath = path.join(manager.directory, 'source.conf');
    await fs.mkdir(manager.directory, { recursive: true });
    await fs.writeFile(sourcePath, VALID_CONFIG);
    manager.runHelper = async () => {
        throw new Error('Stockage sécurisé indisponible.');
    };

    try {
        await assert.rejects(manager.importConfiguration(sourcePath), /Stockage sécurisé indisponible/);
        await assert.rejects(fs.access(path.join(manager.directory, '.incoming.conf')));
    } finally {
        await cleanup();
    }
});
