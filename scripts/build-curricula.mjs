#!/usr/bin/env node
/*
 * build-curricula.mjs — turn the teachers' vocabulary CSVs (curricula/) into
 * PHRASES-shaped modules the multi-syllable demo can load
 * (docs/multi-syllable/curricula/).
 *
 * Usage:
 *   node scripts/build-curricula.mjs
 *
 * The output is COMMITTED, because GitHub Pages serves docs/ with no build
 * step. Re-running on unchanged CSVs must produce no diff.
 *
 * Then run scripts/tts/build_native_audio.py to voice any new texts for the
 * "Play native voice" button. curricula/README.md walks through adding a list.
 *
 * This is the same authoring-time step phrases.js documents: resolveSandhi()
 * runs here, once, and its output is stored; test_phrases.mjs re-runs it over
 * the stored modules and fails on drift. Nothing here is guessed — a row that
 * can't be read unambiguously is skipped with a printed warning, and the
 * summary at the end says how many.
 *
 * Reading the authored pinyin:
 *   - Spaces separate syllables (not words), so a vocabulary row is ONE word
 *     (`words: [n]`); a sentence row has no recoverable word boundaries and
 *     gets one block per syllable.
 *   - The CSVs write T3 sandhi in citation form (nǐ hǎo) but write 不 and 一
 *     in their SURFACE form (bú jiàn, yí xià). So 不/一 are re-cited (bù, yī)
 *     and tagged with `morph`, and resolveSandhi()'s answer is then checked
 *     against what the author wrote. A disagreement is skipped, not
 *     overridden: the classic case is 一个 written `yí ge`, where the
 *     neutral-toned 个 hides the T4 that triggers the rise.
 *   - 一 written yī is left untagged: that is the author saying it's a
 *     numeral/ordinal (二零一零, 星期一), which sandhi.js says must not be
 *     tagged, and which tone sequence alone can't tell us.
 *   - Punctuation ends a clause, and T3 sandhi does not cross one
 *     (`Nǐ hǎo! Hǎo jiǔ…` is two T3 pairs, not a four-long run). Sentences
 *     with more than one clause store `clauses` (syllables per clause) so the
 *     drift test can resolve them the same way.
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resolveSandhi } from '../docs/single-word/sandhi.js';

const ROOT = join(import.meta.dirname, '..');
const SRC = join(ROOT, 'curricula');
const OUT = join(ROOT, 'docs', 'multi-syllable', 'curricula');
const TARGETS = JSON.parse(readFileSync(join(ROOT, 'docs/single-word/targets.json'), 'utf8')).syllables;

// Combining marks, indexed by tone. NFD splits ǎ into a + U+030C, so tone
// reading and re-toning are both one-character operations on the mark.
const MARKS = ['', ...[0x304, 0x301, 0x30C, 0x300].map(c => String.fromCharCode(c))];

/** Minimal RFC-4180 reader: quoted fields may hold commas. Drops the BOM. */
function parseCsv (text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter(r => r.some(f => f.trim()));
  return body.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] || '').trim()])));
}

function toneOf (syl) {
  const t = MARKS.findIndex((m, i) => i > 0 && syl.normalize('NFD').includes(m));
  return t === -1 ? 0 : t;
}

/** The same syllable with its tone mark swapped (only called on marked ones). */
function retone (syl, tone) {
  const from = MARKS[toneOf(syl)];
  return syl.normalize('NFD').replace(from, MARKS[tone]).normalize('NFC');
}

/** targets.json key: letters only, lower-case, ü as v, erhua r dropped. */
function baseOf (syl) {
  let b = syl.normalize('NFC').replace(/[üǖǘǚǜ]/gi, 'v').normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase();
  if (b.endsWith('r') && b !== 'er') b = b.slice(0, -1);
  return b;
}

/**
 * One CSV row -> one phrase, or a string saying why not. `id` is the
 * tone-stripped syllables, as in phrases.js ('ni-hao').
 */
function buildPhrase (row, isSentence) {
  const hanzi = row.Simplified;
  const chars = [...hanzi].filter(c => /\p{Script=Han}/u.test(c));
  const clauses = [];
  const syllables = [];
  for (const token of row.Pinyin.split(/\s+/).filter(Boolean)) {
    const pinyin = token.replace(/[^\p{L}\p{M}]/gu, '');
    if (pinyin) {
      if (!clauses.length || clauses.at(-1).closed) clauses.push({ n: 0 });
      clauses.at(-1).n++;
      syllables.push({ pinyin, base: baseOf(pinyin), tone: toneOf(pinyin) });
    }
    if (/[^\p{L}\p{M}]$/u.test(token) && clauses.length) clauses.at(-1).closed = true;
  }

  // Line hanzi up with syllables so 不/一 can be found. An erhua syllable
  // (diǎnr) spells two characters, 点儿.
  let c = 0;
  for (const s of syllables) {
    if (!TARGETS[s.base]) return `'${s.pinyin}' is not a known syllable`;
    s.char = chars[c++];
    if (/r$/i.test(s.pinyin) && s.base !== 'er') {
      if (chars[c] !== '儿') return `can't align erhua '${s.pinyin}' with the hanzi`;
      c++;
    }
  }
  if (c !== chars.length || syllables.some(s => !s.char)) {
    return `${syllables.length} syllables don't line up with ${chars.length} characters`;
  }

  const written = syllables.map(s => s.tone);
  for (const s of syllables) {
    if (s.char === '不' && s.base === 'bu' && s.tone) {
      s.morph = 'bu';
      if (s.tone !== 4) { s.pinyin = retone(s.pinyin, 4); s.tone = 4; }
    } else if (s.char === '一' && s.base === 'yi' && s.tone && s.tone !== 1) {
      s.morph = 'yi';
      s.pinyin = retone(s.pinyin, 1); s.tone = 1;
    }
    delete s.char;
  }

  const surfaceTones = [], acceptedTones = [];
  let at = 0;
  for (const { n } of clauses) {
    const r = resolveSandhi(syllables.slice(at, at + n));
    if (r.flags.length) return `ambiguous ${r.flags[0].runLength}-long T3 run`;
    surfaceTones.push(...r.surfaceTones);
    acceptedTones.push(...r.acceptedTones);
    at += n;
  }

  for (let i = 0; i < syllables.length; i++) {
    const s = syllables[i];
    if (s.morph && surfaceTones[i] !== written[i]) {
      return `'${row.Pinyin}': sandhi gives ${s.base}${surfaceTones[i]} where the author wrote ${s.base}${written[i]}`;
    }
    for (const t of acceptedTones[i]) {
      if (t && !TARGETS[s.base][t]) return `no target band for ${s.base}${t}`;
    }
  }

  // Field order matches phrases.js so the output reads like it.
  const out = syllables.map((s, i) => {
    const syl = { pinyin: s.pinyin };
    if (surfaceTones[i] !== s.tone) syl.surfacePinyin = retone(s.pinyin, surfaceTones[i]);
    if (acceptedTones[i].length > 1) syl.altPinyin = retone(s.pinyin, acceptedTones[i][1]);
    Object.assign(syl, { base: s.base, tone: s.tone });
    if (s.morph) syl.morph = s.morph;
    return syl;
  });
  const phrase = { id: syllables.map(s => s.base).join('-'), hanzi };
  if (!isSentence && out.length > 1) phrase.words = [out.length];
  if (clauses.length > 1) phrase.clauses = clauses.map(k => k.n);
  phrase.gloss = row.English;
  phrase.syllables = out;
  phrase.surfaceTones = surfaceTones;
  if (acceptedTones.some(a => a.length > 1)) phrase.acceptedTones = acceptedTones;
  return phrase;
}

const j = (v) => JSON.stringify(v);
const flat = (o) => `{ ${Object.entries(o).map(([k, v]) => `${k}: ${j(v)}`).join(', ')} }`;

/** phrases.js-like layout: one syllable per line, so diffs stay readable. */
function serialize (phrases) {
  return '[\n' + phrases.map(p => {
    const lines = Object.entries(p).map(([k, v]) => k === 'syllables'
      ? `    syllables: [\n${v.map(s => '      ' + flat(s)).join(',\n')}\n    ]`
      : `    ${k}: ${j(v)}`);
    return `  {\n${lines.join(',\n')}\n  }`;
  }).join(',\n') + '\n]';
}

const lists = [];
for (let n = 1; n <= 16; n++) {
  lists.push({
    id: `frequency-${n}`,
    label: `Frequency list ${n}`,
    rows: parseCsv(readFileSync(join(SRC, 'frequency', `${n}.csv`), 'utf8'))
  });
}
const amazing = parseCsv(readFileSync(join(SRC, 'Amazing_Chinese_Vocabulary List.csv'), 'utf8'));
for (const session of [...new Set(amazing.map(r => Number(r.Session)))].sort((a, b) => a - b)) {
  lists.push({
    id: `amazing-chinese-${session}`,
    label: `Amazing Chinese, session ${session}`,
    rows: amazing.filter(r => Number(r.Session) === session)
  });
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const HEADER = '// GENERATED by scripts/build-curricula.mjs from curricula/*.csv — do not hand-edit.\n' +
  '// Same shape as ../phrases.js; `clauses` is explained in the build script.\n';
let built = 0, skipped = 0;
for (const list of lists) {
  const phrases = [];
  for (const row of list.rows) {
    const p = buildPhrase(row, /^Sentence/i.test(row.Hint));
    if (typeof p === 'string') {
      skipped++;
      console.warn(`SKIP ${list.id} #${row.Index} ${row.Simplified}: ${p}`);
      continue;
    }
    if (phrases.some(q => q.id === p.id)) p.id += `-${row.Index}`;
    phrases.push(p);
  }
  built += phrases.length;
  writeFileSync(join(OUT, `${list.id}.js`), `${HEADER}\nexport const PHRASES = ${serialize(phrases)};\n`);
}
writeFileSync(join(OUT, 'index.js'), HEADER + '\n' +
  '/** Every generated list, in menu order. `file` is relative to this module. */\n' +
  `export const CURRICULA = [\n${lists.map(({ id, label }) => '  ' + flat({ id, label, file: `./${id}.js` })).join(',\n')}\n];\n`);

console.log(`${built} phrases in ${lists.length} lists, ${skipped} rows skipped.`);
if (readdirSync(OUT).length !== lists.length + 1) throw new Error('unexpected files in output dir');
