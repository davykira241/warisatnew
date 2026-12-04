'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FILTER_LISTS, BRAVE_RESOURCES_URL } = require('./filter-list-manager.cjs');

test('le moteur Brave charge les principales listes officielles Brave et uBlock Origin', () => {
    const ads = FILTER_LISTS.ads.join('\n');
    const trackers = FILTER_LISTS.trackers.join('\n');

    for (const value of [
        'filters.txt',
        'filters-general.txt',
        'badware.txt',
        'resource-abuse.txt',
        'unbreak.txt',
        'quick-fixes.txt',
        'easylist.txt',
        'brave-specific.txt',
        'brave-social.txt',
        'brave-sugarcoat.txt',
        'brave-firstparty.txt',
        'annoyances-cookies.txt',
        'brave-cookie-specific.txt'
    ]) {
        assert.ok(ads.includes(value), 'Liste Brave manquante : ' + value);
    }

    assert.ok(trackers.includes('easyprivacy.txt'), 'EasyPrivacy doit être chargée.');
    assert.ok(trackers.includes('privacy.txt'), 'uBlock Privacy doit être chargée.');
    assert.ok(BRAVE_RESOURCES_URL.includes('brave/adblock-resources'));
});
