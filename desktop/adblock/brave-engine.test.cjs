'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FilterSet, Engine } = require('adblock-rs');

test('le module natif Brave vérifie les règles réseau et cosmétiques', () => {
    const filters = new FilterSet(true);
    filters.addFilters([
        '||ads.example.test^$script',
        'example.test##.warisat-ad-slot'
    ].join('\n'));

    const engine = new Engine(filters);
    const blocked = engine.check(
        'https://ads.example.test/banner.js',
        'https://example.test/watch',
        'script',
        'get',
        true
    );
    assert.equal(blocked.should_block, true);

    const cosmetic = engine.urlCosmeticResources('https://example.test/watch');
    assert.ok(cosmetic.hide_selectors.includes('.warisat-ad-slot'));
});
