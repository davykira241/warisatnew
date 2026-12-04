'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AdblockManager } = require('./adblock-manager.cjs');

function makeManager(engine) {
    const manager = Object.create(AdblockManager.prototype);
    manager.ready = true;
    manager.settings = {
        value: { enabled: true, ads: true, trackers: false, popups: true },
        get: () => ({ enabled: true, ads: true, trackers: false, popups: true })
    };
    manager.whitelist = { has: () => false };
    manager.engines = { ads: engine, trackers: null };
    manager.statistics = { record: () => {} };
    manager.onStatusChange = () => {};
    manager.getStatus = () => ({ ready: true });
    return manager;
}

test('les requêtes média sont examinées par les filtres au lieu d’être ignorées', async () => {
    let checked = null;
    const manager = makeManager({
        onBeforeRequest: (details, callback) => {
            checked = details;
            callback({ cancel: true });
        }
    });

    const result = await manager.onBeforeRequest({
        id: 27,
        url: 'https://cdn.example/video.mp4',
        resourceType: 'media',
        referrer: 'https://player.example/watch'
    });

    assert.equal(checked.url, 'https://cdn.example/video.mp4');
    assert.deepEqual(result, { cancel: true });
});

test('les règles de document et sous-document sont vérifiées explicitement', async () => {
    let matchedRequest = null;
    const manager = makeManager({
        match: request => {
            matchedRequest = request;
            return { match: true };
        },
        onBeforeRequest: () => {
            throw new Error('Les requêtes de document doivent utiliser match().');
        }
    });

    const result = await manager.onBeforeRequest({
        id: 28,
        url: 'https://redirector.example/',
        resourceType: 'mainFrame',
        referrer: 'https://player.example/watch'
    });

    assert.equal(matchedRequest.url, 'https://redirector.example/');
    assert.deepEqual(result, { cancel: true });
});
