#!/usr/bin/env node
/*
 * native-audio-items.mjs — print, as JSON, every text the shipped apps can
 * show, for build_native_audio.py to voice:
 *
 *   [{ "hanzi": "你好", "token": "ni3hao3" }, ...]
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
 * undigited (妈妈 → ma1ma).
 */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DOCS = join(import.meta.dirname, '..', '..', 'docs');
const load = path => import(pathToFileURL(join(DOCS, path)).href);

const { PHRASES } = await load('multi-syllable/phrases.js');
const { CURRICULA } = await load('multi-syllable/curricula/index.js');
const { WORDS } = await load('single-word/words.js');

const items = new Map();
const add = (hanzi, token) => { if (!items.has(hanzi)) items.set(hanzi, { hanzi, token }); };
const phraseToken = p => p.syllables.map(s => s.base + (s.tone || '')).join('');

for (const p of PHRASES) add(p.hanzi, phraseToken(p));
for (const c of CURRICULA) {
  for (const p of (await load(join('multi-syllable/curricula', c.file))).PHRASES) add(p.hanzi, phraseToken(p));
}
for (const w of WORDS) add(w.hanzi, w.syllable + w.tone);

process.stdout.write(JSON.stringify([...items.values()]));
