'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const projectRoot = path.resolve(__dirname, '..');

function assertParses(relativePath) {
    const absolutePath = path.join(projectRoot, relativePath);
    const source = fs.readFileSync(absolutePath, 'utf8');

    assert.doesNotThrow(
        () => new vm.Script(source, { filename: relativePath }),
        relativePath + ' doit être un fichier JavaScript valide.'
    );
}

test('les fichiers Electron de la vue Films sont syntaxiquement valides', () => {
    assertParses('desktop/film-view-manager.cjs');
    assertParses('desktop/main.cjs');
    assertParses('desktop/preload.cjs');
});

test('le JavaScript intégré dans index.html est syntaxiquement valide', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    const inlineScripts = [
        ...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)
    ];

    assert.ok(inlineScripts.length > 0, 'index.html doit contenir un script intégré.');

    inlineScripts.forEach((match, index) => {
        assert.doesNotThrow(
            () => new vm.Script(match[1], { filename: 'index.html:inline-script-' + (index + 1) }),
            'Le script intégré numéro ' + (index + 1) + ' doit être valide.'
        );
    });
});

test('les erreurs ERR_ABORTED de navigations secondaires ne sont pas des pannes Films', () => {
    const source = fs.readFileSync(path.join(projectRoot, 'desktop/film-view-manager.cjs'), 'utf8');
    const moduleStub = { exports: {} };
    const fakeRequire = id => {
        if (id === 'electron') return { WebContentsView: class WebContentsView {} };
        if (id === './security/url-validator.cjs') return {
            normalizeHttpUrl: value => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
                } catch {
                    return null;
                }
            }
        };
        throw new Error('Module inattendu dans le test : ' + id);
    };

    vm.runInNewContext(source, {
        module: moduleStub,
        exports: moduleStub.exports,
        require: fakeRequire,
        console,
        setImmediate
    });

    const { isNavigationAbortedError } = moduleStub.exports;
    assert.equal(isNavigationAbortedError({ message: "ERR_ABORTED (-3) loading 'https://w1fky.com/link2'" }), true);
    assert.equal(isNavigationAbortedError({ errno: -3 }), true);
    assert.equal(isNavigationAbortedError({ message: 'net::ERR_BLOCKED_BY_CLIENT' }), true);
    assert.equal(isNavigationAbortedError({ errno: -20 }), true);
    assert.equal(isNavigationAbortedError({ message: 'net::ERR_CONNECTION_TIMED_OUT' }), false);
});

test('la détection des flux MPV ne produit aucune notification dans l’interface', () => {
    const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /media-detected-notice/);

    const handler = html.match(/function handleDetectedMedia\(stream\) \{[\s\S]*?\n        \}/);
    assert.ok(handler, 'Le gestionnaire silencieux de détection doit être présent.');
    assert.match(handler[0], /detectedStreamId = stream\.id;/);
    assert.doesNotMatch(handler[0], /showToast|classList|playDetectedStream|playWithMpv/);
});

test('les commandes WebContentsView sont exposées par preload et enregistrées dans main', () => {
    const main = fs.readFileSync(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
    const preload = fs.readFileSync(path.join(projectRoot, 'desktop/preload.cjs'), 'utf8');

    const methods = [
        ['openFilmView', 'film-view:open'],
        ['setFilmViewBounds', 'film-view:set-bounds'],
        ['setFilmViewVisible', 'film-view:set-visible'],
        ['navigateFilmView', 'film-view:navigate'],
        ['destroyFilmView', 'film-view:destroy']
    ];

    for (const [method, channel] of methods) {
        assert.ok(preload.includes(method + ':'), 'Preload doit exposer ' + method + '.');
        assert.ok(main.includes('ipcMain.handle(\'' + channel + '\''), 'Main doit gérer ' + channel + '.');
    }
});
