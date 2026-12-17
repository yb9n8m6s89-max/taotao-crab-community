'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../src/window-control/play-music.js'), 'utf8');

function fixture({ tracks = [], playing = true, current = 'wanted' } = {}) {
  const played = [];
  const library = { tracks: { whose: ({name}) => () => tracks.filter(t => t.name() === name) } };
  const music = {
    libraryPlaylists: [library], playerState: () => playing ? 'playing' : 'paused',
    currentTrack: { persistentID: () => current }, play: t => played.push(t.persistentID())
  };
  const run = vm.runInNewContext(script + '\nrun', {Application: () => music, delay() {}});
  return {play: (title, artist) => JSON.parse(run([title, artist])), played};
}

const song = (artist, id) => ({name: () => '夜曲', artist: () => artist, persistentID: () => id});
test('matches title and artist and confirms the actual playing track', () => {
  const f = fixture({tracks:[song('其他歌手', 'other'), song('周杰伦', 'wanted')]});
  assert.equal(f.play('夜曲', '周杰伦').status, 'playing');
  assert.deepEqual(f.played, ['wanted']);
});
test('missing song or artist leaves the player alone', () => {
  const f = fixture({tracks:[song('其他歌手', 'other')]});
  assert.equal(f.play('夜曲', '周杰伦').status, 'not_in_library');
  assert.equal(f.play('不存在', '').status, 'not_in_library');
  assert.deepEqual(f.played, []);
});
test('paused or different track never counts as success', () => {
  for (const state of [{playing:false}, {current:'other'}]) {
    const f = fixture({tracks:[song('周杰伦', 'wanted')], ...state});
    assert.equal(f.play('夜曲', '周杰伦').status, 'playback_unconfirmed');
  }
});
