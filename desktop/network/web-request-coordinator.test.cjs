const test = require('node:test');
const assert = require('node:assert/strict');
const { WebRequestCoordinator } = require('./web-request-coordinator.cjs');

test('coordinates a single Electron listener per event and composes request headers', async () => {
    const calls = new Map();
    const webRequest = {};
    for (const method of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived', 'onCompleted', 'onErrorOccurred']) {
        webRequest[method] = (...args) => {
            calls.set(method, (calls.get(method) || 0) + 1);
            if (args[0] !== null) webRequest[`${method}Listener`] = args[1];
        };
    }
    const coordinator = new WebRequestCoordinator({ webRequest });
    const removeFirst = coordinator.addHandler('beforeSendHeaders', 'first', details => ({
        requestHeaders: { ...details.requestHeaders, Referer: 'https://site.test' }
    }));
    coordinator.addHandler('beforeSendHeaders', 'second', details => ({
        requestHeaders: { ...details.requestHeaders, Origin: 'https://site.test' }
    }));

    assert.deepEqual([...calls.entries()], [
        ['onBeforeRequest', 1],
        ['onBeforeSendHeaders', 1],
        ['onHeadersReceived', 1],
        ['onCompleted', 1],
        ['onErrorOccurred', 1]
    ]);
    const result = await coordinator.dispatch('beforeSendHeaders', { requestHeaders: { Accept: '*/*' } });
    assert.deepEqual(result.requestHeaders, {
        Accept: '*/*',
        Referer: 'https://site.test',
        Origin: 'https://site.test'
    });
    removeFirst();
    coordinator.detach();
    assert.equal(calls.get('onBeforeSendHeaders'), 2);
});
