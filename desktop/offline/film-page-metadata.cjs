'use strict';

const net = require('node:net');

const MAX_IMAGE_URL_LENGTH = 2048;
const MAX_METADATA_TEXT_LENGTH = 1800;

function isSafeFilmImageUrl(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > MAX_IMAGE_URL_LENGTH || /[\r\n]/.test(value)) {
        return false;
    }
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
        if (!hostname.includes('.') || hostname === 'localhost' ||
            hostname.endsWith('.localhost') || hostname.endsWith('.local') ||
            hostname.endsWith('.internal') || net.isIP(hostname)) return false;
        return true;
    } catch {
        return false;
    }
}

function cleanText(value, maxLength = 180) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function normalizeFilmMetadata(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const title = cleanText(value.title, 140);
    const overview = cleanText(value.overview, MAX_METADATA_TEXT_LENGTH);
    const releaseDate = cleanText(value.releaseDate, 32);
    const yearMatch = releaseDate.match(/\b(19|20)\d{2}\b/);
    const genres = Array.isArray(value.genres)
        ? [...new Set(value.genres.map(item => cleanText(item, 36)).filter(Boolean))].slice(0, 8)
        : [];
    const runtime = Number(value.runtime);
    const rating = Number(value.rating);
    const posterUrl = isSafeFilmImageUrl(value.posterUrl) ? value.posterUrl : '';
    const backdropUrl = isSafeFilmImageUrl(value.backdropUrl) ? value.backdropUrl : '';
    const language = cleanText(value.language, 12);

    if (!title && !overview && !posterUrl && !backdropUrl) return null;
    return {
        title,
        overview,
        releaseDate: releaseDate && /^(?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?$/.test(releaseDate) ? releaseDate : '',
        year: yearMatch ? yearMatch[0] : '',
        genres,
        runtime: Number.isFinite(runtime) && runtime >= 1 && runtime <= 600 ? Math.round(runtime) : 0,
        rating: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) / 10 : 0,
        language,
        posterUrl,
        backdropUrl
    };
}

function normalizeStoredFilmMetadata(value) {
    const normalized = normalizeFilmMetadata(value);
    if (!normalized) return null;
    return {
        title: normalized.title,
        overview: normalized.overview,
        releaseDate: normalized.releaseDate,
        year: normalized.year,
        genres: normalized.genres,
        runtime: normalized.runtime,
        rating: normalized.rating,
        language: normalized.language,
        posterUrl: normalized.posterUrl,
        backdropUrl: normalized.backdropUrl
    };
}

function extractFilmMetadataFromDocument(documentRef, locationRef) {
    const text = value => String(value || '').replace(/\s+/g, ' ').trim();
    const meta = selector => text(documentRef.querySelector(selector)?.getAttribute('content'));
    const absoluteImage = value => {
        const candidate = typeof value === 'string' ? value : value?.url || value?.contentUrl || '';
        if (!candidate) return '';
        try {
            const url = new URL(candidate, locationRef.href);
            return url.protocol === 'https:' ? url.href : '';
        } catch {
            return '';
        }
    };

    const structured = [];
    const queue = [];
    for (const script of Array.from(documentRef.querySelectorAll('script[type="application/ld+json"]')).slice(0, 12)) {
        try { queue.push(JSON.parse(script.textContent || '')); } catch {}
    }
    let inspected = 0;
    while (queue.length && inspected < 180) {
        const value = queue.shift();
        inspected += 1;
        if (Array.isArray(value)) {
            queue.push(...value.slice(0, 30));
        } else if (value && typeof value === 'object') {
            const type = Array.isArray(value['@type']) ? value['@type'].join(' ') : String(value['@type'] || '');
            if (/movie|creativework|tvseries|episode/i.test(type)) structured.push(value);
            if (Array.isArray(value['@graph'])) queue.push(...value['@graph'].slice(0, 30));
            for (const key of ['itemListElement', 'mainEntity', 'mainEntityOfPage']) {
                if (value[key] && typeof value[key] === 'object') queue.push(value[key]);
            }
        }
    }

    const movie = structured.find(item => /movie/i.test(String(item['@type'] || ''))) || structured[0] || {};
    const title = text(movie.name) ||
        meta('meta[property="og:title"]') ||
        meta('meta[name="twitter:title"]') ||
        text(documentRef.querySelector('h1')?.textContent) ||
        text(documentRef.title);
    const overview = text(movie.description) ||
        meta('meta[property="og:description"]') ||
        meta('meta[name="description"]') ||
        meta('meta[name="twitter:description"]');

    let image = movie.image || movie.thumbnailUrl || '';
    if (Array.isArray(image)) image = image[0] || '';
    const posterUrl = absoluteImage(image) ||
        absoluteImage(meta('meta[property="og:image"]')) ||
        absoluteImage(meta('meta[name="twitter:image"]')) ||
        absoluteImage(documentRef.querySelector('.poster img, .cover img, .movie-poster img, img[class*="poster"]')?.src) ||
        absoluteImage(documentRef.querySelector('video[poster]')?.poster);

    const releaseDate = text(movie.datePublished || movie.dateCreated || movie.releaseDate) ||
        meta('meta[itemprop="datePublished"]') ||
        meta('meta[property="video:release_date"]');
    const genreValue = movie.genre || [];
    const genres = (Array.isArray(genreValue) ? genreValue : [genreValue])
        .map(item => typeof item === 'string' ? item : item?.name)
        .filter(item => typeof item === 'string')
        .slice(0, 8);
    const ratingValue = movie.aggregateRating?.ratingValue ?? meta('meta[itemprop="ratingValue"]');
    const duration = text(movie.duration);
    const durationMatch = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/i);
    const runtime = durationMatch
        ? (Number(durationMatch[1] || 0) * 60 + Number(durationMatch[2] || 0))
        : 0;

    return {
        title,
        overview,
        releaseDate,
        genres,
        rating: Number(ratingValue) || 0,
        runtime,
        language: text(movie.inLanguage || documentRef.documentElement?.lang || ''),
        posterUrl,
        backdropUrl: absoluteImage(meta('meta[property="og:image"]')) || posterUrl
    };
}

function buildFilmMetadataScript() {
    return '(' + extractFilmMetadataFromDocument.toString() + ')(document, window.location)';
}

module.exports = {
    MAX_IMAGE_URL_LENGTH,
    isSafeFilmImageUrl,
    normalizeFilmMetadata,
    normalizeStoredFilmMetadata,
    extractFilmMetadataFromDocument,
    buildFilmMetadataScript
};
