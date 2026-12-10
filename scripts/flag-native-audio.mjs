#!/usr/bin/env node
/*
 * flag-native-audio.mjs — run the shipped scorer over the "Play native voice"
 * clips (docs/native-audio/, from scripts/tts/build_native_audio.py) and flag
 * the ones that may say the wrong thing, so a human reviewer can listen to
 * those first.
 *
 *   node scripts/flag-native-audio.mjs
 *
 * Writes docs/native-audio/flags.json, which the review page
 * (docs/native-audio/index.html) shows beside each clip, and prints the list.
 * Re-run after rebuilding the clips: an entry whose clip key no longer
 * matches clips.json is ignored by the page.
 *
 * Each clip is scored exactly as a learner's take would be: the
 * single-syllable path (extractFeatures + matchSyllable) for one syllable,
 * the phrase path (extractUtteranceFeatures + scoreUtterance) otherwise,
 * against the surface tones the learner is told to say. Each voice is
 * calibrated on its own clips first (speakerReference, as
 * evaluate-native-acceptance.mjs does for a native speaker), so a voice's
 * pitch range isn't mistaken for a tone error.
 *
 * What gets flagged, strongest first:
 *   - `tone`: a syllable's line sits in ANOTHER tone's band, closer than the
 *     target's — the feedback's "That sounded like tone N" (explainMatch,
 *     which also requires the rule classifier to agree whenever T3 is
 *     involved). On real recordings this catches ~90% of genuinely wrong
 *     tones. When BOTH voices hear the same wrong tone on the same
 *     syllable, the model probably read the text differently (a polyphone,
 *     a neutral tone, sandhi), not just sang one take badly.
 *   - `unscored`: the clip, or one of its toned syllables, could not be
 *     scored at all (no voicing found, a syllable swallowed). Worth a listen
 *     for a dropped or truncated syllable.
 *
 * NOT flagged: syllables that are merely 'close' or 'bad' on height or shape.
 * The scorer is strict on connected speech — about half of real native
 * two-syllable words have at least one such syllable — so those say more
 * about the scorer than the clip. Their counts are printed for context.
 *
 * The flags are a triage, not a verdict: a flagged clip can be fine, and an
 * unflagged one can still be wrong (an odd reading with the right tones, an
 * unnatural rhythm). The reviewer still listens to everything.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { cpus } from 'node:os';
import { join } from 'node:path';

import { analyzeClips } from './lib/analysis-cache.mjs';
import { speakerReference } from './lib/native-scoring.mjs';
import { extractFeatures } from '../docs/single-word/features.js';
import { extractUtteranceFeatures, scoreUtterance } from '../docs/single-word/utterance.js';
import { matchSyllable, buildReferences } from '../docs/single-word/tone-match.js';
import { classify } from '../docs/single-word/classifier.js';
import { explainMatch } from '../docs/single-word/feedback.js';

const ROOT = join(import.meta.dirname, '..');
const DIR = join(ROOT, 'docs', 'native-audio');
const JOBS = Math.max(1, parseInt(process.env.TONEAUDIO_JOBS || String(Math.min(8, cpus().length)), 10));

const { voices, clips } = JSON.parse(readFileSync(join(DIR, 'clips.json'), 'utf8'));
const items = JSON.parse(execFileSync('node', [join(ROOT, 'scripts/tts/native-audio-items.mjs')], { encoding: 'utf8' }))
  .filter(it => clips[it.hanzi]);
const pathOf = (it, v) => join(DIR, v, `${clips[it.hanzi]}.mp3`);

const paths = items.flatMap(it => voices.map(v => pathOf(it, v))).filter(existsSync);
const analyses = await analyzeClips(DIR, paths, { jobs: JOBS, cacheName: 'native-audio', log: m => console.log(m) });

/** Per-syllable { verdict, problem, heardTone } for one clip, scored as a learner's take. */
function score (it, analysis, norm) {
  const { surfaceTones, acceptedTones } = it;
  if (surfaceTones.length === 1) {
    const tone = surfaceTones[0];
    if (tone === 0) return [{ verdict: 'neutral' }];
    const f = extractFeatures(analysis, norm);
    const m = f.voiced ? matchSyllable(f, buildReferences(tone)) : null;
    if (!m) return [{ verdict: 'uncertain' }];
    const why = explainMatch(f, m, { targetTone: tone, classified: classify(tone, f) });
    return [{ verdict: m.verdict, problem: why.kind, heardTone: why.heardTone }];
  }
  const res = extractUtteranceFeatures(analysis, norm, surfaceTones, acceptedTones);
  if (!res.voiced) return null;
  return scoreUtterance(res.syllables, surfaceTones, acceptedTones).verdicts;
}

const flags = {};
const tally = { clips: 0, tone: 0, unscored: 0, syllables: 0, good: 0, close: 0, bad: 0 };
for (const voice of voices) {
  const mine = items.map(it => ({ it, entry: analyses.get(pathOf(it, voice)) }))
    .filter(x => x.entry && x.entry.analysis);
  const norm = speakerReference(mine.map(({ it, entry }) => ({ ...it, analysis: entry.analysis })));
  for (const it of items) {
    const entry = analyses.get(pathOf(it, voice));
    const verdicts = entry && entry.analysis ? score(it, entry.analysis, norm) : null;
    tally.clips++;
    let flag = null;
    const syllables = [];
    if (!verdicts) {
      flag = { kind: 'unscored', syllables };
    } else {
      verdicts.forEach((v, i) => {
        if (it.surfaceTones[i] === 0) return;
        if (['good', 'close', 'bad'].includes(v.verdict)) { tally.syllables++; tally[v.verdict]++; }
        if (v.problem === 'tone') syllables.push({ i, heard: v.heardTone });
        else if (v.verdict === 'uncertain') syllables.push({ i, heard: null });
      });
      if (syllables.some(s => s.heard)) flag = { kind: 'tone', syllables };
      else if (syllables.length) flag = { kind: 'unscored', syllables };
    }
    if (!flag) continue;
    tally[flag.kind]++;
    (flags[it.hanzi] ||= { key: clips[it.hanzi], voices: {} }).voices[voice] = flag;
  }
}

// Same wrong tone on the same syllable in every voice: likely a misreading.
for (const f of Object.values(flags)) {
  const heard = voices.map(v => f.voices[v]?.kind === 'tone'
    ? new Set(f.voices[v].syllables.filter(s => s.heard).map(s => `${s.i}:${s.heard}`))
    : new Set());
  f.allVoices = [...heard[0]].some(x => heard.every(h => h.has(x)));
}

const ordered = Object.fromEntries(Object.entries(flags).sort(([, a], [, b]) => a.key.localeCompare(b.key)));
writeFileSync(join(DIR, 'flags.json'), JSON.stringify(ordered, null, 1) + '\n');

/* ------------------------------------------------------------- report */
const byHanzi = new Map(items.map(it => [it.hanzi, it]));
const describe = (it, flag) => flag.kind === 'unscored' && !flag.syllables.length
  ? 'could not be scored'
  : flag.syllables.map(s => `${it.pinyin[s.i]} ${s.heard ? `→ T${s.heard}` : 'unscored'}`).join(', ');
const rank = f => (f.allVoices ? 0 : Object.values(f.voices).some(v => v.kind === 'tone') ? 1 : 2);
const pct = (n, d) => `${(100 * n / d).toFixed(1)}%`;

console.log(`\n${tally.clips} clips: ${tally.tone} with a wrong-tone flag, ${tally.unscored} not fully scorable.`);
console.log(`Toned syllables: ${pct(tally.good, tally.syllables)} good, ${pct(tally.close, tally.syllables)} close, ` +
  `${pct(tally.bad, tally.syllables)} bad (context only; close/bad are not flagged).`);
console.log(`${Object.values(flags).filter(f => f.allVoices).length} texts have the same wrong tone in every voice.\n`);
for (const [hanzi, f] of Object.entries(flags).sort(([, a], [, b]) => rank(a) - rank(b) || a.key.localeCompare(b.key))) {
  const it = byHanzi.get(hanzi);
  const parts = voices.filter(v => f.voices[v]).map(v => `${v}: ${describe(it, f.voices[v])}`);
  console.log(`${f.allVoices ? '!!' : rank(f) === 1 ? ' !' : ' ?'} ${hanzi} (${it.pinyin.join(' ')})  ${parts.join('; ')}`);
}
console.log('\n!! same wrong tone in every voice   ! wrong tone in one voice   ? not fully scorable');
console.log('Wrote docs/native-audio/flags.json');
