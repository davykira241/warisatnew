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


test('cible le bon film dans une page Films qui contient plusieurs fiches et des jaquettes lazy-loadées', () => {
    const graph = [
        {
            '@type': 'Movie',
            name: 'Un autre film',
            description: 'Synopsis qui ne doit pas être utilisé.',
            image: 'https://cdn.films.example/autre.jpg'
        },
        {
            '@type': 'Movie',
            name: 'Le Grand Voyage',
            description: 'Une expédition à travers le monde.',
            datePublished: '2022-05-14',
            genre: ['Aventure', 'Drame'],
            duration: 'PT1H58M',
            image: { url: 'https://cdn.films.example/grand-voyage.jpg' }
        }
    ];
    const elements = {
        'script[type="application/ld+json"]': [{ textContent: JSON.stringify({ '@graph': graph }) }],
        'h1, h2, [itemprop="name"]': [{ textContent: 'Catalogue Films' }],
        'img': [{
            currentSrc: '',
            getAttribute: name => ({
                alt: 'Le Grand Voyage',
                'data-src': 'https://cdn.films.example/lazy-grand-voyage.jpg'
            })[name] || ''
        }],
        'meta[property="og:title"]': { getAttribute: () => 'Catalogue Films' }
    };
    const documentRef = {
        title: 'Catalogue Films',
        documentElement: { lang: 'fr' },
        querySelectorAll: selector => elements[selector] || [],
        querySelector: selector => elements[selector] || null
    };
    const result = vm.runInNewContext(buildFilmMetadataScript('Le Grand Voyage'), {
        document: documentRef,
        window: { location: new URL('https://films.example/catalogue') },
        URL
    });

    assert.equal(result.title, 'Le Grand Voyage');
    assert.equal(result.overview, 'Une expédition à travers le monde.');
    assert.equal(result.releaseDate, '2022-05-14');
    assert.equal(result.runtime, 118);
    assert.equal(result.posterUrl, 'https://cdn.films.example/grand-voyage.jpg');
    assert.equal(result.sourceUrl, 'https://films.example/catalogue');
});
