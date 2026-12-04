'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FILTER_LISTS } = require('./filter-list-manager.cjs');

test('les listes uBlock Origin complémentaires sont présentes dans les moteurs Ghostery', () => {
    const ads = FILTER_LISTS.ads.join('\n');
    const trackers = FILTER_LISTS.trackers.join('\n');

    for (const list of [
        'filters.txt',
        'unbreak.txt',
        'badware.txt',
        'resource-abuse.txt',
        'annoyances.txt',
        'annoyances-others.txt'
    ]) {
        assert.ok(ads.includes(list), 'Liste publicitaire uBO manquante : ' + list);
    }

    assert.ok(trackers.includes('privacy.txt'), 'Liste uBO Privacy manquante.');
    assert.ok(ads.includes('easylist.txt'), 'EasyList doit rester active.');
    assert.ok(trackers.includes('easyprivacy.txt'), 'EasyPrivacy doit rester active.');
});
