'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('le preload anti-popup agit dans le monde principal de chaque frame', () => {
    const source = fs.readFileSync(path.join(__dirname, 'anti-popup-preload.cjs'), 'utf8');
    const listeners = new Map();
    const pageWindow = { open: () => ({ opened: true }) };
    const pageDocument = {
        addEventListener: (name, callback) => listeners.set(name, callback)
    };

    vm.runInNewContext(source, {
        require: id => {
            assert.equal(id, 'electron');
            return {
                contextBridge: {
                    executeInMainWorld: ({ func }) => func()
                }
            };
        },
        window: pageWindow,
        location: { protocol: 'https:' },
        document: pageDocument,
        console
    });

    assert.equal(pageWindow.open('https://advert.example/'), null);

    let prevented = false;
    let stopped = false;
    const blankAnchor = {
        nodeType: 1,
        tagName: 'A',
        target: '_blank',
        getAttribute: name => name === 'target' ? '_blank' : null
    };
    listeners.get('click')({
        composedPath: () => [blankAnchor],
        button: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault: () => { prevented = true; },
        stopImmediatePropagation: () => { stopped = true; }
    });
    assert.equal(prevented, true);
    assert.equal(stopped, true);

    prevented = false;
    stopped = false;
    const sameContextAnchor = {
        nodeType: 1,
        tagName: 'A',
        target: '_self',
        getAttribute: name => name === 'target' ? '_self' : null
    };
    listeners.get('click')({
        composedPath: () => [sameContextAnchor],
        button: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault: () => { prevented = true; },
        stopImmediatePropagation: () => { stopped = true; }
    });
    assert.equal(prevented, false);
    assert.equal(stopped, false);
});
