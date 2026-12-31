'use strict';

const MAX_HLS_MANIFEST_BYTES = 512 * 1024;

function parseAttributeList(line) {
    const colon = String(line || '').indexOf(':');
    const source = colon >= 0 ? String(line).slice(colon + 1) : '';
    const attributes = {};
    const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
    let match;
    while ((match = pattern.exec(source))) {
        attributes[match[1].toUpperCase()] = match[2].replace(/^"|"$/g, '').trim();
    }
    return attributes;
}

function parseResolution(value) {
    const match = String(value || '').match(/^(\d{2,5})x(\d{2,5})$/i);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

function isLikelyVideoVariant(attributes = {}) {
    if (attributes.RESOLUTION) return true;
    const codecs = String(attributes.CODECS || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
    if (!codecs.length) return true;
    const audioCodec = /^(?:mp4a|ac-3|ec-3|ac-4|opus|vorbis|flac|alac|mha1|mhm1)/i;
    const videoCodec = /(?:avc1|hvc1|hev1|vp09|vp9|av01|theora|dvhe|dvh1)/i;
    if (codecs.some(codec => videoCodec.test(codec))) return true;
    return !codecs.every(codec => audioCodec.test(codec));
}

function inspectHlsManifest(value) {
    const text = String(value || '').replace(/^\uFEFF/, '').trim();
    if (!text || Buffer.byteLength(text, 'utf8') > MAX_HLS_MANIFEST_BYTES || !/^#EXTM3U(?:\r?\n|$)/i.test(text)) {
        return { valid: false, reasonCode: 'invalid-manifest' };
    }

    const lines = text.split(/\r?\n/).map(line => line.trim());
    const variantEntries = [];
    const audioRenditions = [];
    const subtitleRenditions = [];
    let pendingVariant = null;

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (!line) continue;

        if (/^#EXT-X-STREAM-INF:/i.test(line)) {
            pendingVariant = parseAttributeList(line);
            continue;
        }

        if (/^#EXT-X-MEDIA:/i.test(line)) {
            const attributes = parseAttributeList(line);
            const type = String(attributes.TYPE || '').toUpperCase();
            const rendition = {
                type,
                groupId: attributes['GROUP-ID'] || '',
                name: attributes.NAME || '',
                uri: attributes.URI || '',
                isDefault: String(attributes.DEFAULT || '').toUpperCase() === 'YES',
                isAutoselect: String(attributes.AUTOSELECT || '').toUpperCase() === 'YES'
            };
            if (type === 'AUDIO') audioRenditions.push(rendition);
            if (type === 'SUBTITLES') subtitleRenditions.push(rendition);
            continue;
        }

        if (pendingVariant && !line.startsWith('#')) {
            const resolution = parseResolution(pendingVariant.RESOLUTION);
            variantEntries.push({
                uri: line,
                bandwidth: Number(pendingVariant['AVERAGE-BANDWIDTH'] || pendingVariant.BANDWIDTH || 0),
                resolution,
                codecs: pendingVariant.CODECS || '',
                audioGroup: pendingVariant.AUDIO || '',
                videoLikely: isLikelyVideoVariant(pendingVariant)
            });
            pendingVariant = null;
        }
    }

    const hasEndList = lines.some(line => /^#EXT-X-ENDLIST\s*$/i.test(line));
    const hasExtInf = lines.some(line => /^#EXTINF:/i.test(line));
    const hasEncryption = lines.some(line => {
        if (!/^#EXT-X-(?:SESSION-)?KEY:/i.test(line)) return false;
        const attributes = parseAttributeList(line);
        return String(attributes.METHOD || '').toUpperCase() !== 'NONE';
    });
    const hasByteRanges = lines.some(line => /^#EXT-X-BYTERANGE:/i.test(line));
    const hasInitMap = lines.some(line => /^#EXT-X-MAP:/i.test(line));
    const segmentCount = variantEntries.length
        ? 0
        : lines.filter(line => line && !line.startsWith('#')).length;

    return {
        valid: true,
        isMaster: variantEntries.length > 0,
        variantEntries,
        audioRenditions,
        subtitleRenditions,
        hasEndList,
        hasExtInf,
        hasEncryption,
        hasByteRanges,
        hasInitMap,
        segmentCount,
        hasSeparateAudio: audioRenditions.some(item => Boolean(item.uri)),
        isCompleteVodMedia: variantEntries.length === 0 && hasEndList && hasExtInf && segmentCount > 0 && !hasEncryption
    };
}

function isCompleteVodPlaylist(manifest) {
    return Boolean(
        manifest &&
        manifest.valid === true &&
        manifest.isMaster !== true &&
        manifest.hasEndList === true &&
        manifest.hasExtInf === true &&
        manifest.segmentCount > 0 &&
        manifest.hasEncryption !== true
    );
}

module.exports = {
    MAX_HLS_MANIFEST_BYTES,
    inspectHlsManifest,
    isCompleteVodPlaylist,
    parseAttributeList,
    parseResolution,
    isLikelyVideoVariant
};
