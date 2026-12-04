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
