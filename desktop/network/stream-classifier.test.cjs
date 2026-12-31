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


test('classifies AVI, MPEG-TS and opaque video downloads from response metadata', () => {
    assert.deepEqual(classifyMediaResource('https://cdn.example/download?id=1','video/mp2t','Media'),{type:'mpeg-ts',extension:'mpeg-ts'});
    assert.deepEqual(classifyMediaResource('https://cdn.example/download?id=2','video/x-msvideo','Media'),{type:'avi',extension:'avi'});
    assert.deepEqual(classifyMediaResource('https://cdn.example/download.php?id=3','application/octet-stream','Fetch',{'content-disposition':"attachment; filename*=UTF-8''Le%20Film.mkv"}),{type:'mkv',extension:'mkv'});
});
