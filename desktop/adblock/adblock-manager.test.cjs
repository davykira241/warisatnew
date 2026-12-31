'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    AdblockManager,
    mapElectronRequestType,
    getEngineResult
} = require('./adblock-manager.cjs');

function makeManager(engines) {
    const records = [];
    const manager = Object.create(AdblockManager.prototype);
    manager.ready = true;
    manager.settings = {
        value: { enabled: true, ads: true, trackers: true, popups: true },
        get: () => ({ enabled: true, ads: true, trackers: true, popups: true })
    };
    manager.whitelist = { has: () => false };
    manager.engines = engines;
    manager.allowSignedDownloadRequest = () => false;
    manager.statistics = { record: category => records.push(category) };
    manager.onStatusChange = () => {};
    manager.getStatus = () => ({ ready: true });
    manager.testRecords = records;
    return manager;
}

test('la règle Brave ne bloque pas une URL signée /dl/ uniquement dans le WebContents Films autorisé', async () => {
    const engines = {
        ads: { check: () => ({ should_block: true }) },
        trackers: { check: () => ({ should_block: true }) }
    };
    const manager = makeManager(engines);
    const filmContents = { id: 42 };
    manager.allowSignedDownloadRequest = details => details.webContents === filmContents || details.webContentsId === filmContents.id;
    const url = 'https://u14.vidzy.org/dl/asset/sd.mp4?e=1798768231&r=1048576&t=g&s=signature&fn=';

    const allowed = await manager.onBeforeRequest({
        webContents: filmContents, url, resourceType: 'other', method: 'GET',
        referrer: 'https://player.example/embed/1'
    });
    assert.deepEqual(allowed, {});
    assert.deepEqual(manager.testRecords, []);

    const blocked = await manager.onBeforeRequest({
        webContentsId: 77, url, resourceType: 'other', method: 'GET',
        referrer: 'https://untrusted.example/'
    });
    assert.deepEqual(blocked, { cancel: true });
    assert.deepEqual(manager.testRecords, ['ads']);
});

test('les types de ressources Electron sont traduits vers les types Brave', () => {
    assert.equal(mapElectronRequestType('mainFrame'), 'document');
    assert.equal(mapElectronRequestType('subFrame'), 'subdocument');
    assert.equal(mapElectronRequestType('xhr'), 'xmlhttprequest');
    assert.equal(mapElectronRequestType('media'), 'media');
    assert.equal(mapElectronRequestType('script'), 'script');
    assert.equal(mapElectronRequestType('unknown'), 'other');
});

test('les requêtes média sont examinées par le moteur Brave', async () => {
    let checked = null;
    const manager = makeManager({
        ads: {
            check: (...args) => {
                checked = args;
                return { should_block: true, rewritten_url: null };
            }
        },
        trackers: { check: () => ({ should_block: false }) }
    });

    const result = await manager.onBeforeRequest({
        id: 27,
        url: 'https://cdn.example/video.mp4',
        resourceType: 'media',
        method: 'GET',
        referrer: 'https://player.example/watch'
    });

    assert.deepEqual(checked, [
        'https://cdn.example/video.mp4',
        'https://player.example/watch',
        'media',
        'get',
        true
    ]);
    assert.deepEqual(result, { cancel: true });
    assert.deepEqual(manager.testRecords, ['ads']);
});

test('un flux vidéo sans règle correspondante reste autorisé', async () => {
    const manager = makeManager({
        ads: { check: () => ({ should_block: false }) },
        trackers: { check: () => ({ should_block: false }) }
    });

    const result = await manager.onBeforeRequest({
        url: 'https://cdn.example/episode.m3u8',
        resourceType: 'media',
        referrer: 'https://player.example/watch'
    });

    assert.deepEqual(result, {});
    assert.deepEqual(manager.testRecords, []);
});

test('les navigations principales sont évaluées comme des documents', async () => {
    let checkedType = null;
    const manager = makeManager({
        ads: {
            check: (_url, _source, type) => {
                checkedType = type;
                return { should_block: true };
            }
        },
        trackers: { check: () => ({ should_block: false }) }
    });

    const result = await manager.onBeforeRequest({
        url: 'https://redirector.example/',
        resourceType: 'mainFrame',
        referrer: 'https://player.example/'
    });

    assert.equal(checkedType, 'document');
    assert.deepEqual(result, { cancel: true });
});

test('la réécriture d’une URL demandée est renvoyée à Electron', async () => {
    const manager = makeManager({
        ads: {
            check: () => ({ should_block: false, rewritten_url: 'https://safe.example/video.mp4' })
        },
        trackers: { check: () => ({ should_block: false }) }
    });

    const result = await manager.onBeforeRequest({
        url: 'https://safe.example/video.mp4?utm_source=ad',
        resourceType: 'media',
        referrer: 'https://player.example/'
    });

    assert.deepEqual(result, { redirectURL: 'https://safe.example/video.mp4' });
});

test('la vérification des résultats Brave garde le format boolean ou objet', () => {
    assert.deepEqual(
        getEngineResult({ check: () => true }, 'https://a.example/', '', 'document'),
        { shouldBlock: true, rewrittenUrl: null }
    );
});


test('les règles cosmétiques procédurales Brave sont transmises au preload', () => {
    const action = JSON.stringify({
        selector: [
            { type: 'css-selector', arg: '.sponsored-card' },
            { type: 'has-text', arg: 'Sponsored' }
        ],
        action: { type: 'remove' }
    });
    const manager = makeManager({
        ads: {
            urlCosmeticResources: () => ({
                hide_selectors: ['.advertisement'],
                procedural_actions: [action],
                exceptions: [],
                generichide: true,
                injected_script: ''
            }),
            hiddenClassIdSelectors: () => []
        },
        trackers: { urlCosmeticResources: () => ({
            hide_selectors: [], procedural_actions: [], exceptions: [], generichide: true, injected_script: ''
        }) }
    });

    const result = manager.getCosmeticResources('https://player.example/watch');
    assert.deepEqual(result.proceduralActions, [action]);
    assert.deepEqual(result.selectors, ['.advertisement']);
});

test('les fenêtres publicitaires sont vérifiées par le moteur Brave', () => {
    const manager = makeManager({
        ads: {
            check: (url, sourceUrl, type) => ({
                should_block: url.includes('advert') && sourceUrl.includes('player') && type === 'document'
            })
        },
        trackers: { check: () => ({ should_block: false }) }
    });

    assert.equal(manager.shouldBlockPopup(
        'https://advert.example/pop',
        'https://player.example/watch'
    ), true);
    assert.deepEqual(manager.testRecords, ['popups']);
});
