#!/usr/bin/env node
/*
 * native-audio-items.mjs — print, as JSON, every text the shipped apps can
 * show, for build_native_audio.py to voice:
 *
 *   [{ "hanzi": "你好", "token": "ni3hao3", "pinyin": ["ní", "hǎo"],
 *      "surfaceTones": [2, 3], "acceptedTones": [[2], [3]] }, ...]
 *
 * Read through Node, as import_phrases.py does, because the phrase modules
 * are the source of truth and a second parser would be a second thing that
 * can drift. Sources: the built-in phrases.js, every list in
 * curricula/index.js (so a newly built curriculum is picked up with no edit
 * here), and the single-word demo's WORDS.
 *
 * Deduplicated on the exact hanzi string, because that is what the voice
 * reads and what the apps look clips up by. `token` is only there to make
 * file names readable: base syllables with citation tone digits, neutral
 * undigited (妈妈 → ma1ma). `pinyin` and the tones are what a learner is
 * told to say (after sandhi), for flag-native-audio.mjs to score the clip
 * against.
 */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DOCS = join(import.meta.dirname, '..', '..', 'docs');
const load = path => import(pathToFileURL(join(DOCS, path)).href);

const { PHRASES } = await load('multi-syllable/phrases.js');
const { CURRICULA } = await load('multi-syllable/curricula/index.js');
const { WORDS } = await load('single-word/words.js');

const items = new Map();
const add = item => { if (!items.has(item.hanzi)) items.set(item.hanzi, item); };
const fromPhrase = p => ({
  hanzi: p.hanzi,
  token: p.syllables.map(s => s.base + (s.tone || '')).join(''),
  pinyin: p.syllables.map(s => s.surfacePinyin || s.pinyin),
  surfaceTones: p.surfaceTones,
  acceptedTones: p.acceptedTones || p.surfaceTones.map(t => [t])
});

for (const p of PHRASES) add(fromPhrase(p));
for (const c of CURRICULA) {
  for (const p of (await load(join('multi-syllable/curricula', c.file))).PHRASES) add(fromPhrase(p));
}
for (const w of WORDS) {
  add({ hanzi: w.hanzi, token: w.syllable + w.tone, pinyin: [w.pinyin], surfaceTones: [w.tone], acceptedTones: [[w.tone]] });
}

process.stdout.write(JSON.stringify([...items.values()]));
