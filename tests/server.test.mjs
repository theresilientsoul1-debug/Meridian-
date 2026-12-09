// Run: node tests/server.test.mjs
import assert from 'node:assert/strict';
import { audioType, MAX_AUDIO } from '../netlify/lib/jobs.mjs';
assert.equal(audioType('audio/webm;codecs=opus'), 'audio/webm');
assert.equal(audioType('audio/mp4'), 'audio/mp4');
assert.equal(audioType('Audio/MP4; codecs="mp4a.40.2"'), 'audio/mp4');
assert.equal(audioType('audio/x-m4a'), 'audio/mp4');
assert.equal(audioType('application/json'), '');
assert.equal(audioType('text/html'), '');
assert.equal(audioType(null), '');
assert.ok(MAX_AUDIO <= 4.5 * 1024 * 1024, 'stays under Netlify request limit');
console.log('ok audioType');
