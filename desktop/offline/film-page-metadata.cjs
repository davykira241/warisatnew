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

function extractFilmMetadataFromDocument(documentRef, locationRef, expectedTitle = '') {
    const text = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const meta = selector => text(documentRef.querySelector(selector)?.getAttribute('content'));
    const normalizeTitle = value => text(value)
        .normalize('NFD')
        .replace(/[\\u0300-\\u036f]/g, '')
        .toLocaleLowerCase()
        .replace(/\\b(?:1080p|720p|2160p|4k|hdrip|webrip|web-dl|bluray|x264|x265|h264|h265)\\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/\\s+/g, ' ');
    const titleScore = value => {
        const candidate = normalizeTitle(value);
        const expected = normalizeTitle(expectedTitle);
        if (!candidate || !expected) return 0;
        if (candidate === expected) return 100;
        if (candidate.includes(expected) || expected.includes(candidate)) return 70;
        const left = new Set(candidate.split(' ').filter(word => word.length > 2));
        const right = new Set(expected.split(' ').filter(word => word.length > 2));
        if (!left.size || !right.size) return 0;
        const common = [...left].filter(word => right.has(word)).length;
        return Math.round(common / Math.max(left.size, right.size) * 50);
    };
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
    for (const script of Array.from(documentRef.querySelectorAll('script[type="application/ld+json"]') || []).slice(0, 16)) {
        try { queue.push(JSON.parse(script.textContent || '')); } catch {}
    }
    let inspected = 0;
    while (queue.length && inspected < 240) {
        const value = queue.shift();
        inspected += 1;
        if (Array.isArray(value)) {
            queue.push(...value.slice(0, 40));
            continue;
        }
        if (!value || typeof value !== 'object') continue;
        if (value['@type'] || value.name || value.headline) structured.push(value);
        for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'about', 'subjectOf', 'associatedMedia']) {
            if (value[key] && typeof value[key] === 'object') queue.push(value[key]);
        }
    }

    const movieCandidates = structured.filter(item =>
        /movie|tvseries|tvepisode|creativework/i.test(String(item['@type'] || ''))
    );
    const namedCandidates = movieCandidates.length
        ? movieCandidates
        : structured.filter(item => typeof item.name === 'string' && item.name.trim());
    let movie = {};
    if (expectedTitle) {
        const best = namedCandidates
            .map(item => ({ item, score: titleScore(item.name || item.headline) }))
            .sort((left, right) => right.score - left.score)[0];
        if (best && best.score > 0) movie = best.item;
    } else {
        movie = movieCandidates[0] || namedCandidates[0] || {};
    }

    const headings = Array.from(documentRef.querySelectorAll('h1, h2, [itemprop="name"]') || []).slice(0, 40);
    const matchingHeading = expectedTitle
        ? headings.map(node => ({ node, score: titleScore(node.textContent) }))
            .sort((left, right) => right.score - left.score)
            .find(entry => entry.score > 0)?.node
        : null;
    const headingText = text(matchingHeading?.textContent) ||
        text(documentRef.querySelector('h1')?.textContent);
    const title = text(movie.name || movie.headline) ||
        headingText ||
        meta('meta[property="og:title"]') ||
        meta('meta[name="twitter:title"]') ||
        text(documentRef.title);
    const overview = text(movie.description) ||
        meta('meta[property="og:description"]') ||
        meta('meta[name="description"]') ||
        meta('meta[name="twitter:description"]');

    const images = Array.from(documentRef.querySelectorAll('img') || []).slice(0, 100);
    const imageUrl = image => {
        const srcset = text(image?.getAttribute?.('srcset') || image?.getAttribute?.('data-srcset'));
        const firstSrcset = srcset ? srcset.split(',')[0].trim().split(/\\s+/)[0] : '';
        return image?.currentSrc ||
            image?.getAttribute?.('data-src') ||
            image?.getAttribute?.('data-lazy-src') ||
            image?.getAttribute?.('data-original') ||
            image?.getAttribute?.('src') ||
            firstSrcset ||
            '';
    };
    const matchingImage = expectedTitle
        ? images.map(image => ({
            image,
            score: titleScore(image.getAttribute?.('alt') || image.getAttribute?.('title') || image.getAttribute?.('data-title'))
        })).sort((left, right) => right.score - left.score).find(entry => entry.score > 0)?.image
        : null;

    let image = movie.image || movie.thumbnailUrl || movie.thumbnail || '';
    if (Array.isArray(image)) image = image[0] || '';
    const posterUrl = absoluteImage(image) ||
        absoluteImage(matchingImage ? imageUrl(matchingImage) : '') ||
        absoluteImage(meta('meta[property="og:image"]')) ||
        absoluteImage(meta('meta[name="twitter:image"]')) ||
        absoluteImage(imageUrl(images.find(node => /poster|cover|movie/i.test(String(node.className || '') + ' ' + (node.getAttribute?.('alt') || ''))))) ||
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
    const durationMatch = duration.match(/^PT(?:(\\d+)H)?(?:(\\d+)M)?$/i);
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
        backdropUrl: absoluteImage(meta('meta[property="og:image"]')) || posterUrl,
        sourceUrl: String(locationRef.href || '')
    };
}
function buildFilmMetadataScript(expectedTitle = '') {
    const title = typeof expectedTitle === 'string' ? expectedTitle.slice(0, 140) : '';
    return '(' + extractFilmMetadataFromDocument.toString() + ')(document, window.location, ' + JSON.stringify(title) + ')';
}

module.exports = {
    MAX_IMAGE_URL_LENGTH,
    isSafeFilmImageUrl,
    normalizeFilmMetadata,
    normalizeStoredFilmMetadata,
    extractFilmMetadataFromDocument,
    buildFilmMetadataScript
};
