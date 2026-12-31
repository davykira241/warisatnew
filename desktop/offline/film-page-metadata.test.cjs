'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
    isSafeFilmImageUrl,
    normalizeFilmMetadata,
    normalizeStoredFilmMetadata,
    buildFilmMetadataScript
} = require('./film-page-metadata.cjs');

test('autorise les images HTTPS publiques et refuse les destinations locales ou dangereuses', () => {
    assert.equal(isSafeFilmImageUrl('https://cdn.films.example/poster.jpg'), true);
    assert.equal(isSafeFilmImageUrl('http://cdn.films.example/poster.jpg'), false);
    assert.equal(isSafeFilmImageUrl('https://localhost/poster.jpg'), false);
    assert.equal(isSafeFilmImageUrl('https://192.168.1.10/poster.jpg'), false);
    assert.equal(isSafeFilmImageUrl('https://cdn.films.example/poster.jpg\r\nX-Test: 1'), false);
    assert.equal(isSafeFilmImageUrl('javascript:alert(1)'), false);
});

test('normalise les champs cinéma et limite les valeurs non fiables', () => {
    const metadata = normalizeFilmMetadata({
        title: '  Le   Grand Film  ',
        overview: 'Une histoire '.repeat(300),
        releaseDate: '2024-11-08',
        genres: ['Action', 'Drame', 'Action', '', null],
        runtime: 132,
        rating: 8.27,
        language: 'fr-FR',
        posterUrl: 'https://cdn.films.example/poster.jpg',
        backdropUrl: 'http://cdn.films.example/backdrop.jpg'
    });
    assert.equal(metadata.title, 'Le Grand Film');
    assert.equal(metadata.year, '2024');
    assert.equal(metadata.releaseDate, '2024-11-08');
    assert.equal(metadata.genres.length, 2);
    assert.equal(metadata.runtime, 132);
    assert.equal(metadata.rating, 8.3);
    assert.equal(metadata.overview.length, 1800);
    assert.equal(metadata.posterUrl, 'https://cdn.films.example/poster.jpg');
    assert.equal(metadata.backdropUrl, '');
    assert.equal(normalizeStoredFilmMetadata(metadata).posterUrl, 'https://cdn.films.example/poster.jpg');
});

test('construit un extracteur de métadonnées depuis Open Graph et JSON-LD', () => {
    const elements = {
        'script[type="application/ld+json"]': [{
            textContent: JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'Movie',
                name: 'La Nuit des étoiles',
                description: 'Un voyage au cinéma.',
                datePublished: '2023-07-12',
                genre: ['Science-fiction', 'Aventure'],
                duration: 'PT2H04M',
                aggregateRating: { ratingValue: '7.8' },
                image: 'https://cdn.films.example/poster.jpg'
            })
        }],
        'meta[property="og:title"]': { getAttribute: () => 'Titre OG' },
        'meta[property="og:description"]': { getAttribute: () => 'Description OG' },
        'meta[property="og:image"]': { getAttribute: () => 'https://cdn.films.example/backdrop.jpg' }
    };
    const documentRef = {
        title: 'Page film',
        documentElement: { lang: 'fr' },
        querySelectorAll: selector => elements[selector] || [],
        querySelector: selector => elements[selector] || null
    };
    const result = vm.runInNewContext(buildFilmMetadataScript(), {
        document: documentRef,
        window: { location: new URL('https://films.example/watch/1') },
        URL
    });
    assert.equal(result.title, 'La Nuit des étoiles');
    assert.equal(result.overview, 'Un voyage au cinéma.');
    assert.equal(result.releaseDate, '2023-07-12');
    assert.deepEqual(Array.from(result.genres), ['Science-fiction', 'Aventure']);
    assert.equal(result.runtime, 124);
    assert.equal(result.rating, 7.8);
    assert.equal(result.posterUrl, 'https://cdn.films.example/poster.jpg');
    assert.equal(result.backdropUrl, 'https://cdn.films.example/backdrop.jpg');
});
