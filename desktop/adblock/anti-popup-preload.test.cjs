'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('le preload installe la protection anti-popup dans le monde principal', () => {
    const source = fs.readFileSync(path.join(__dirname, 'anti-popup-preload.cjs'), 'utf8');
    const listeners = new Map();
    const pageWindow = { open: () => ({ opened: true }), location: { protocol: 'https:', href: 'https://player.example/' } };
    const pageDocument = {
        readyState: 'loading',
        addEventListener: (name, callback) => listeners.set(name, callback),
        createElement: () => ({ setAttribute() {}, appendChild() {}, remove() {} }),
        querySelectorAll: () => []
    };
    const injectedFunctions = [];

    vm.runInNewContext(source, {
        require: id => {
            assert.equal(id, 'electron');
            return {
                contextBridge: {
                    executeInMainWorld: ({ func, args }) => {
                        injectedFunctions.push({ func, args });
                        if (!args) func();
                    }
                },
                ipcRenderer: {
                    sendSync: () => ({ selectors: [], injectedScript: '' })
                }
            };
        },
        window: pageWindow,
        document: pageDocument,
        console
    });

    assert.equal(injectedFunctions.length, 1);
    assert.match(source, /function applyProceduralActionFilters/);
    assert.match(source, /case 'has-text'/);
    assert.match(source, /case 'remove'/);
    injectedFunctions[0].func();
    assert.equal(pageWindow.open('https://advert.example/'), null);
});

test('le preload ne modifie pas les pages non HTTP(S)', () => {
    const source = fs.readFileSync(path.join(__dirname, 'anti-popup-preload.cjs'), 'utf8');
    let executed = false;

    vm.runInNewContext(source, {
        require: () => ({
            contextBridge: { executeInMainWorld: () => { executed = true; } },
            ipcRenderer: { sendSync: () => ({ selectors: [], injectedScript: '' }) }
        }),
        window: { location: { protocol: 'file:', href: 'file:///index.html' } },
        document: { addEventListener() {} },
        console
    });

    assert.equal(executed, false);
});
