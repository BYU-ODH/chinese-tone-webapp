#!/usr/bin/env node
/*
 * evaluate-aishell3.mjs — native acceptance on AISHELL-3: does the SHIPPED
 * phrase scorer mark correct standard-Mandarin productions as correct, across
 * 218 native speakers instead of the two or three in a ToneAudio drop?
 *
 * Same question and same scoring as evaluate-native-acceptance.mjs's ToneAudio
 * half (lib/native-scoring.mjs): each utterance goes through guided
 * segmentation → extractSyllableFeatures → scoreUtterance, in both register
 * regimes (CALIBRATED on the speaker's own clips, and FRESH), with the
 * simulated false-accept rate beside it.
 *
 * Differences from ToneAudio, all forced by the corpus:
 *   - Utterances are read SENTENCES (2–12 syllables in the sample), so results
 *     are split by length: the 2-syllable band is the one comparable to the
 *     ToneAudio doubles; longer bands add segmentation difficulty.
 *   - Tone labels are SURFACE tones as heard by AISHELL's annotators (你好 =
 *     ni2 hao3), so sandhi is NOT re-applied and each syllable accepts exactly
 *     its labelled tone — slightly stricter than the app, which also accepts
 *     sandhi alternatives. 5 (neutral) maps to the app's 0: shown, never scored.
 *   - Calibration is in-sample (built from the same ~27 clips per speaker that
 *     are scored), as in the ToneAudio harness.
 *
 * Requires the sample fetched by scripts/fetch-aishell3.mjs.
 *
 * AISHELL3_SPEAKERS=SSB0011,SSB0033 restricts the run to those speakers and
 * adds a row per speaker (and per speaker × length band); with AISHELL3_ALL=1
 * it scores EVERY utterance of theirs instead of the sample (calibration then
 * draws on up to REF_CLIPS of them). Speaker-filtered runs are logged under
 * corpus 'aishell3-speakers', so they never mix with the 218-speaker baseline.
 *
 *   TONEAUDIO_JOBS=12 node scripts/evaluate-aishell3.mjs [dataDir]
 *   AISHELL3_LABEL="..." node scripts/evaluate-aishell3.mjs
 *   AISHELL3_SPEAKERS=SSB0011,SSB0033,SSB0145 AISHELL3_ALL=1 node scripts/evaluate-aishell3.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

import { FEATURE_CACHE_VERSION } from './lib/corpus-eval.mjs';
import { analyzeClips } from './lib/analysis-cache.mjs';
import { appendRun } from './lib/bench-log.mjs';
import { parseContent } from './fetch-aishell3.mjs';
import { pct, speakerReference, emptyTally, scoreClip, summarize } from './lib/native-scoring.mjs';
import { SpeakerNormalizer } from '../docs/single-word/features.js';
import { extractUtteranceFeatures } from '../docs/single-word/utterance.js';

const DIR = process.argv[2] || join(homedir(), 'datasets', 'AISHELL-3', 'data');
const LABEL = process.env.AISHELL3_LABEL || 'unlabeled run';
const JOBS = Math.max(1, parseInt(process.env.TONEAUDIO_JOBS || '1', 10));
const SPEAKERS = (process.env.AISHELL3_SPEAKERS || '').split(',').map(x => x.trim()).filter(Boolean);
const ALL_UTTERANCES = process.env.AISHELL3_ALL === '1';
const BANDS = [[1, 1], [2, 2], [3, 4], [5, 6], [7, 8], [9, 12], [13, Infinity]]; // the sample only has 2–12
const bandOf = n => BANDS.find(([lo, hi]) => n >= lo && n <= hi);
const bandName = ([lo, hi]) => (lo === hi ? `${lo} syl` : hi === Infinity ? `${lo}+ syl` : `${lo}–${hi} syl`);

/** spk-info.txt → speaker → { age, gender, accent } */
function speakerInfo () {
  const info = {};
  for (const line of readFileSync(join(DIR, 'spk-info.txt'), 'utf8').split('\n')) {
    const [id, age, gender, accent] = line.trim().split(/\s+/);
    if (/^SSB\d{4}$/.test(id)) info[id] = { age, gender, accent };
  }
  return info;
}

/** Sampled (or, with AISHELL3_ALL, every) utterances that are on disk and fully tone-labelled. */
function loadClips () {
  let utterances = ALL_UTTERANCES
    ? ['train', 'test'].flatMap(split => parseContent(split, readFileSync(join(DIR, split, 'content.txt'), 'utf8')))
    : JSON.parse(readFileSync(join(DIR, 'sample.json'), 'utf8')).utterances;
  if (SPEAKERS.length) utterances = utterances.filter(u => SPEAKERS.includes(u.speaker));
  const info = speakerInfo();
  let missing = 0;
  let unlabeled = 0;
  const clips = [];
  for (const u of utterances) {
    const path = join(DIR, u.split, 'wav', u.speaker, `${u.id}.wav`);
    if (!existsSync(path)) { missing++; continue; }
    const tones = u.pinyin.map(p => { const m = p.match(/([1-5])$/); return m ? +m[1] % 5 : null; });
    if (tones.some(t => t === null)) { unlabeled++; continue; }
    clips.push({ ...u, ...info[u.speaker], path, nSyl: tones.length,
      surfaceTones: tones, acceptedTones: tones.map(t => [t]) });
  }
  return { clips, missing, unlabeled };
}

function tallyGroups (clips, regime, calibrations) {
  const groups = {};
  const perSpeaker = {};
  const add = (key, c, res) => { groups[key] = groups[key] || emptyTally(); scoreClip(groups[key], c, res, {}); };
  for (const c of clips) {
    const norm = regime === 'calibrated' ? calibrations[c.speaker] : new SpeakerNormalizer();
    const res = extractUtteranceFeatures(c.analysis, norm, c.surfaceTones, c.acceptedTones);
    if (!res.voiced) continue;
    add('all', c, res);
    add(`length ${bandName(bandOf(c.nSyl))}`, c, res);
    add(`accent ${c.accent}`, c, res);
    add(`gender ${c.gender}`, c, res);
    if (SPEAKERS.length) {
      add(`${c.speaker}`, c, res);
      add(`${c.speaker} ${bandName(bandOf(c.nSyl))}`, c, res);
    }
    perSpeaker[c.speaker] = perSpeaker[c.speaker] || emptyTally();
    scoreClip(perSpeaker[c.speaker], c, res, {});
  }
  return {
    groups: Object.fromEntries(Object.entries(groups).map(([k, t]) => [k, summarize(t)])),
    perSpeaker: Object.fromEntries(Object.entries(perSpeaker).map(([k, t]) => [k, summarize(t)]))
  };
}

const quantile = (xs, q) => { const v = xs.slice().sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(q * v.length))]; };

async function main () {
  console.log('='.repeat(64));
  console.log('AISHELL-3 — native acceptance across many standard-Mandarin speakers');
  console.log('='.repeat(64));
  const { clips: all, missing, unlabeled } = loadClips();
  console.log(`${all.length} clips from ${new Set(all.map(c => c.speaker)).size} speakers ` +
    `(${missing} sampled files not on disk, ${unlabeled} with an untoned syllable skipped)`);

  const analyses = await analyzeClips(DIR, all.map(c => c.path), { jobs: JOBS, cacheName: 'AISHELL-3', log: m => console.log(`  ${m}`) });
  const clips = all
    .map(c => ({ ...c, analysis: analyses.get(c.path).analysis }))
    .filter(c => c.analysis)
    .sort((a, b) => a.id.localeCompare(b.id));

  const calibrations = {};
  for (const speaker of [...new Set(clips.map(c => c.speaker))]) {
    calibrations[speaker] = speakerReference(clips.filter(c => c.speaker === speaker));
  }

  const results = {};
  for (const regime of ['calibrated', 'fresh']) {
    const { groups, perSpeaker } = tallyGroups(clips, regime, calibrations);
    console.log(`\n${regime.toUpperCase()}`);
    console.log('  group               utterances all good   syl good  good+close  wrong acc.   T1 good  T2 good  T3 good  T4 good   misses: height/shape/tone');
    const order = ['all', ...BANDS.map(b => `length ${bandName(b)}`), 'accent north', 'accent south', 'accent others', 'gender female', 'gender male',
      ...SPEAKERS.flatMap(sp => [sp, ...BANDS.map(b => `${sp} ${bandName(b)}`)])];
    for (const key of order.filter(k => groups[k])) {
      const s = groups[key];
      console.log(`  ${key.padEnd(18)}${pct(s.allGood).padStart(10)} (${String(s.clips).padStart(4)})` +
        `   ${pct(s.good)}     ${pct(s.goodOrClose)}     ${pct(s.falseAccept)}   ` +
        [1, 2, 3, 4].map(t => pct(s.perTone[t])).join('   ') +
        `     ${s.problems.height}/${s.problems.shape}/${s.problems.tone}`);
    }
    const sylGood = Object.values(perSpeaker).map(s => s.good).filter(x => x != null);
    console.log(`  per speaker, syllables marked good (${sylGood.length} speakers): ` +
      `min ${pct(quantile(sylGood, 0))}  10th ${pct(quantile(sylGood, 0.1))}  25th ${pct(quantile(sylGood, 0.25))}  ` +
      `median ${pct(quantile(sylGood, 0.5))}  75th ${pct(quantile(sylGood, 0.75))}  90th ${pct(quantile(sylGood, 0.9))}  max ${pct(quantile(sylGood, 1))}`);
    results[regime] = { groups, perSpeakerSyllableGood: Object.fromEntries(Object.entries(perSpeaker).map(([k, s]) => [k, s.good])) };
  }

  appendRun({
    label: LABEL, corpus: SPEAKERS.length ? 'aishell3-speakers' : 'aishell3-native', featureCacheVersion: FEATURE_CACHE_VERSION,
    sample: { speakerFilter: SPEAKERS.length ? SPEAKERS : 'all', allUtterances: ALL_UTTERANCES, clips: clips.length, speakers: Object.keys(calibrations).length, missing, unlabeled },
    results
  });
}

main();
