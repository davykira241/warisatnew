const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AdblockManager } = require('./adblock-manager.cjs');
const { AdblockSettings } = require('./adblock-settings.cjs');
const { FilterListManager } = require('./filter-list-manager.cjs');
const { WhitelistManager } = require('./whitelist-manager.cjs');
const { isKnownAdRedirectUrl } = require('./ad-domain-rules.cjs');

async function makeTempDirectory(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-adblock-test-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}

test('known Monetag redirect hosts are recognized without matching lookalike domains', () => {
    assert.equal(isKnownAdRedirectUrl('https://w1fky.com/link2?var=1'), true);
    assert.equal(isKnownAdRedirectUrl('https://sub.w1fky.com/path'), true);
    assert.equal(isKnownAdRedirectUrl('https://monetag.com/script.js'), true);
    assert.equal(isKnownAdRedirectUrl('https://w1fky.com.example.test/'), false);
    assert.equal(isKnownAdRedirectUrl('https://example.com/'), false);
    assert.equal(isKnownAdRedirectUrl('not a url'), false);
});

test('settings persist boolean options and reject invalid values', async t => {
    const directory = await makeTempDirectory(t);
    const filePath = path.join(directory, 'settings.json');
    const settings = new AdblockSettings(filePath);
    assert.deepEqual(await settings.load(), { enabled: true, ads: true, trackers: true, popups: true });
    await settings.set('trackers', false);
    assert.deepEqual(await new AdblockSettings(filePath).load(), {
        enabled: true, ads: true, trackers: false, popups: true
    });
    await assert.rejects(settings.set('trackers', 'false'), /invalide/);
});

test('whitelist matches exact domains and subdomains without matching deceptive suffixes', async t => {
    const directory = await makeTempDirectory(t);
    const filePath = path.join(directory, 'whitelist.json');
    const whitelist = new WhitelistManager(filePath);
    await whitelist.load();
    await whitelist.set('https://Example.com/path', true);
    assert.equal(whitelist.has('https://example.com/watch'), true);
    assert.equal(whitelist.has('https://player.example.com/embed'), true);
    assert.equal(whitelist.has('https://example.com.attacker.test/'), false);
    await assert.rejects(whitelist.set('javascript:alert(1)', true), /invalide/);
});

test('filter engines use persistent cache offline and refresh only on request', async t => {
    const directory = await makeTempDirectory(t);
    let fetched = 0;
    class FakeBlocker {
        constructor(name) {
            this.name = name;
        }

        serialize() {
            return Buffer.from(this.name);
        }

        static deserialize(buffer) {
            return new FakeBlocker(buffer.toString());
        }

        static async fromLists(fetchImpl, urls) {
            await fetchImpl(urls[0]);
            fetched += 1;
            return new FakeBlocker(`fresh-${fetched}`);
        }
    }

    const first = new FilterListManager({
        cacheDirectory: directory,
        blockerClass: FakeBlocker,
        fetchImpl: async () => ({ ok: true })
    });
    const loaded = await first.load();
    assert.equal(loaded.ads.name, 'fresh-1');
    assert.equal(loaded.trackers.name, 'fresh-2');
    assert.equal(fetched, 2);

    const offline = new FilterListManager({
        cacheDirectory: directory,
        blockerClass: FakeBlocker,
        fetchImpl: async () => { throw new Error('offline'); }
    });
    const cached = await offline.load();
    assert.equal(cached.ads.name, 'fresh-1');
    assert.equal(cached.trackers.name, 'fresh-2');
    assert.equal(fetched, 2);
    await offline.load({ refresh: true });
    assert.equal(fetched, 2);
});

test('adblock manager blocks matched requests, counts observed blocks, and respects whitelist and streaming exceptions', async t => {
    const directory = await makeTempDirectory(t);
    const handlers = new Map();
    const ipcHandlers = new Map();
    const engine = category => ({
        onBeforeRequest(details, callback) {
            callback(details.url.includes(category) ? { cancel: true } : {});
        },
        onHeadersReceived(_details, callback) {
            callback({});
        },
        onInjectCosmeticFilters: async () => {},
        match(request) {
            return { match: request.url.includes(category) };
        }
    });
    const electronSession = {
        registerPreloadScript: () => 1,
        unregisterPreloadScript: () => {}
    };
    const ipcMain = {
        handle: (name, handler) => ipcHandlers.set(name, handler),
        removeHandler: name => ipcHandlers.delete(name)
    };
    const coordinator = {
        addHandler: (event, name, handler) => {
            handlers.set(`${event}:${name}`, handler);
            return () => handlers.delete(`${event}:${name}`);
        }
    };
    const filterListManager = {
        engines: null,
        load: async () => ({ ads: engine('ads'), trackers: engine('trackers') }),
        getStatus: () => ({ ready: true, updatedAt: '2026-01-01T00:00:00.000Z' })
    };
    const manager = new AdblockManager({
        electronSession,
        ipcMain,
        webRequestCoordinator: coordinator,
        userDataPath: directory,
        filterListManager
    });
    await manager.initialize();
    const beforeRequest = handlers.get('beforeRequest:ghostery-adblock');
    const adsResult = await beforeRequest({
        url: 'https://ads.cdn.test/banner.js',
        resourceType: 'Script',
        referrer: 'https://site.test/watch'
    });
    assert.deepEqual(adsResult, { cancel: true });
    assert.equal(manager.getStatus().statistics.ads, 1);

    assert.deepEqual(await beforeRequest({
        url: 'https://w1fky.com/link2?var=361759',
        resourceType: 'MainFrame',
        referrer: 'https://site.test/watch'
    }), { cancel: true });
    assert.equal(manager.getStatus().statistics.ads, 2);
    assert.equal(manager.shouldBlockPopup(
        'https://w1fky.com/link2?var=361759',
        'https://site.test/watch'
    ), true);

    await manager.setWhitelisted('site.test', true);
    assert.deepEqual(await beforeRequest({
        url: 'https://ads.cdn.test/banner.js',
        resourceType: 'Script',
        referrer: 'https://site.test/watch'
    }), {});
    assert.deepEqual(await beforeRequest({
        url: 'https://cdn.test/live.m3u8?token=private',
        resourceType: 'XHR',
        referrer: 'https://other.test/watch'
    }), {});
    assert.equal(manager.getStatus().statistics.ads, 2);
    assert.equal(manager.shouldBlockPopup(
        'https://w1fky.com/link2?var=361759',
        'https://site.test/watch'
    ), false);
    manager.dispose();
});
