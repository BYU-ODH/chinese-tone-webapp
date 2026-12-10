/*
 * Checks for the "Play native voice" clips (docs/native-audio/, written by
 * scripts/tts/build_native_audio.py) and the lookup in
 * docs/single-word/native-audio.js.
 *
 * What this is guarding:
 *   1. Every clip clips.json lists exists in every voice. The apps show the
 *      button for whatever is listed, so a missing file is a button that
 *      silently plays nothing. Typical cause: committing the manifest
 *      without the new mp3s.
 *   2. Presses cycle through the voices in order, starting with the first,
 *      and a single URL (an admin upload in the wrapper) still works.
 *
 * Shipped texts with no clip are only WARNED about: the button just stays
 * hidden for them, and the fix (re-run the build) needs the TTS
 * environment, which not everyone running the tests has.
 *
 * Run from the project root:
 *   node test_native_audio.mjs
 */

import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { nativeClip } from './docs/single-word/native-audio.js';

let pass = 0, fail = 0;
function check (label, got, want) {
  if (got === want) { pass++; console.log(`  PASS: ${label}`); }
  else { fail++; console.log(`  FAIL: ${label}\n        got  ${got}\n        want ${want}`); }
}

const DIR = join(import.meta.dirname, 'docs', 'native-audio');
const { voices, clips } = JSON.parse(readFileSync(join(DIR, 'clips.json'), 'utf8'));

console.log('--- manifest ---');
check('two voices, female first', voices.join(','), 'SSB0011,SSB1365');
const missing = Object.values(clips).flatMap(key => voices.map(v => `${v}/${key}.mp3`))
  .filter(f => !existsSync(join(DIR, f)));
check(`every listed clip exists (${Object.keys(clips).length} texts)`, missing.slice(0, 5).join(' '), '');

const texts = JSON.parse(execFileSync('node', [join(import.meta.dirname, 'scripts/tts/native-audio-items.mjs')], { encoding: 'utf8' }));
const unvoiced = texts.filter(t => !clips[t.hanzi]).map(t => t.hanzi);
const flagsPath = join(DIR, 'flags.json');
if (existsSync(flagsPath)) {
  const stale = Object.entries(JSON.parse(readFileSync(flagsPath, 'utf8'))).filter(([h, f]) => clips[h] !== f.key).length;
  if (stale) console.log(`  WARN: ${stale} scorer flags are for clips that have changed (run scripts/flag-native-audio.mjs)`);
}
if (unvoiced.length) {
  console.log(`  WARN: ${unvoiced.length} shipped texts have no clip (run scripts/tts/build_native_audio.py): ${unvoiced.slice(0, 10).join(' ')}`);
}

console.log('\n--- nativeClip ---');
check('first press, first voice', nativeClip(['f.mp3', 'm.mp3'], 0), 'f.mp3');
check('second press, second voice', nativeClip(['f.mp3', 'm.mp3'], 1), 'm.mp3');
check('third press wraps', nativeClip(['f.mp3', 'm.mp3'], 2), 'f.mp3');
check('a single URL every time', nativeClip('up.mp3', 3), 'up.mp3');
check('none → null', nativeClip(undefined, 0), null);
check('empty → null', nativeClip([], 0), null);

console.log('\n' + '='.repeat(40));
console.log(fail === 0 ? 'All checks passed.' : `Result: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
