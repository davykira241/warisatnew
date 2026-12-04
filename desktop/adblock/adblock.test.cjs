'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AdblockManager } = require('./adblock-manager.cjs');
const { AdblockSettings } = require('./adblock-settings.cjs');
const { FilterListManager, BRAVE_RESOURCES_URL } = require('./filter-list-manager.cjs');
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

test('le moteur Brave sauvegarde et recharge son cache hors ligne', async t => {
    const directory = await makeTempDirectory(t);
    const requests = [];
    const warnings = [];

    class FakeFilterSet {
        constructor(debug) {
            this.debug = debug;
            this.lists = [];
        }
        addFilters(text) {
            this.lists.push(text);
        }
    }

    class FakeEngine {
        constructor(filterSet) {
            this.lists = [...filterSet.lists];
            this.resources = [];
        }
        useResources(resources) {
            this.resources = resources;
        }
        serialize() {
            return Uint8Array.from(Buffer.from(JSON.stringify({
                lists: this.lists,
                resources: this.resources
            }))).buffer;
        }
        deserialize(arrayBuffer) {
            const value = JSON.parse(Buffer.from(arrayBuffer).toString('utf8'));
            this.lists = value.lists;
            this.resources = value.resources;
        }
    }

    const fetchImpl = async url => {
        requests.push(url);
        if (url === BRAVE_RESOURCES_URL) {
            return {
                ok: true,
                json: async () => [{
                    name: 'noopjs',
                    aliases: [],
                    kind: { mime: 'application/javascript' },
                    content: 'KGZ1bmN0aW9uKCl7fSkoKQ=='
                }]
            };
        }
        return { ok: true, text: async () => '||ads.example.test^\nexample.test##.ad' };
    };

    const options = {
        cacheDirectory: directory,
        fetchImpl,
        engineFactory: filterSet => new FakeEngine(filterSet),
        filterSetFactory: debug => new FakeFilterSet(debug),
        onWarning: message => warnings.push(message)
    };

    const first = new FilterListManager(options);
    const loaded = await first.load();
    assert.ok(loaded.ads.lists.length > 0);
    assert.ok(loaded.trackers.lists.length > 0);
    assert.equal(loaded.ads.resources.length, 1);

    const requestsAfterInitialLoad = requests.length;
    const offline = new FilterListManager({
        ...options,
        fetchImpl: async () => { throw new Error('offline'); }
    });
    const cached = await offline.load();
    assert.deepEqual(cached.ads.lists, loaded.ads.lists);
    assert.deepEqual(cached.trackers.lists, loaded.trackers.lists);
    assert.equal(requests.length, requestsAfterInitialLoad);

    await offline.load({ refresh: true });
    assert.equal(offline.getStatus().ready, true);
    assert.ok(warnings.length > 0);
});

test('le gestionnaire Brave bloque les publicités, examine les médias et respecte la liste blanche', async t => {
    const directory = await makeTempDirectory(t);
    const handlers = new Map();
    const ipcHandlers = new Map();
    const preloadScripts = new Map();
    let preloadId = 0;

    const makeEngine = category => ({
        check(url, sourceUrl, type) {
            return {
                should_block: url.includes(category) ||
                    (category === 'ads' && type === 'media' && url.includes('bad-video'))
            };
        },
        urlCosmeticResources: () => ({
            hide_selectors: [],
            exceptions: [],
            generichide: false,
            injected_script: ''
        }),
        hiddenClassIdSelectors: () => []
    });

    const electronSession = {
        registerPreloadScript: script => {
            const id = ++preloadId;
            preloadScripts.set(id, script);
            return id;
        },
        unregisterPreloadScript: id => preloadScripts.delete(id)
    };
    const ipcMain = {
        on: (name, handler) => ipcHandlers.set(name, handler),
        removeListener: name => ipcHandlers.delete(name)
    };
    const coordinator = {
        addHandler: (event, name, handler) => {
            handlers.set(event + ':' + name, handler);
            return () => handlers.delete(event + ':' + name);
        }
    };
    const filterListManager = {
        load: async () => ({ ads: makeEngine('ads'), trackers: makeEngine('trackers') }),
        getStatus: () => ({ ready: true, engine: 'Brave adblock-rust' })
    };
    const manager = new AdblockManager({
        electronSession,
        ipcMain,
        webRequestCoordinator: coordinator,
        userDataPath: directory,
        filterListManager
    });

    await manager.initialize();
    const beforeRequest = handlers.get('beforeRequest:brave-adblock');
    assert.equal(typeof beforeRequest, 'function');

    const adsResult = await beforeRequest({
        url: 'https://ads.cdn.test/banner.js',
        resourceType: 'Script',
        method: 'GET',
        referrer: 'https://site.test/watch'
    });
    assert.deepEqual(adsResult, { cancel: true });
    assert.equal(manager.getStatus().statistics.ads, 1);

    const mediaAdResult = await beforeRequest({
        url: 'https://cdn.test/bad-video.mp4',
        resourceType: 'Media',
        method: 'GET',
        referrer: 'https://site.test/watch'
    });
    assert.deepEqual(mediaAdResult, { cancel: true });
    assert.equal(manager.getStatus().statistics.ads, 2);

    assert.deepEqual(await beforeRequest({
        url: 'https://cdn.test/live.m3u8?token=private',
        resourceType: 'Media',
        method: 'GET',
        referrer: 'https://site.test/watch'
    }), {});

    assert.deepEqual(await beforeRequest({
        url: 'https://w1fky.com/link2?var=361759',
        resourceType: 'MainFrame',
        method: 'GET',
        referrer: 'https://site.test/watch'
    }), { cancel: true });
    assert.equal(manager.getStatus().statistics.ads, 3);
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
    assert.equal(manager.shouldBlockPopup(
        'https://w1fky.com/link2?var=361759',
        'https://site.test/watch'
    ), false);

    manager.dispose();
    assert.equal(ipcHandlers.size, 0);
    assert.equal(preloadScripts.size, 0);
});
