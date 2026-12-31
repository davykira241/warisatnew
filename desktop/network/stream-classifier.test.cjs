const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyMediaResource } = require('./stream-classifier.cjs');

test('classifies extensionless video responses from their MIME type', () => {
    assert.deepEqual(classifyMediaResource('https://cdn.example/play?id=42', 'video/mp4', 'Media'), {
        type: 'mp4',
        extension: 'mp4'
    });
    assert.deepEqual(classifyMediaResource('https://cdn.example/play?id=42', 'video/quicktime', 'Media'), {
        type: 'mov',
        extension: 'mov'
    });
    assert.deepEqual(classifyMediaResource('https://cdn.example/play?id=42', 'video/x-matroska', 'Media'), {
        type: 'mkv',
        extension: 'mkv'
    });
});

test('does not classify HLS transport fragments as downloadable files', () => {
    assert.equal(classifyMediaResource('https://cdn.example/segment.ts', 'video/mp2t', 'Media').type, 'mpeg-ts');
    assert.equal(classifyMediaResource('https://cdn.example/segment.m4s', 'video/iso.segment', 'Media').type, 'segment');
});
