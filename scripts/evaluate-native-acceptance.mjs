#!/usr/bin/env node
/*
 * evaluate-native-acceptance.mjs — how often does the SHIPPED scorer mark a
 * native speaker's correct production as correct, and how often does it accept
 * the wrong tone?
 *
 * Native-speaker testing reported natural 中国 / 你好 / 老师 productions coming
 * back "Almost". That is a false-reject complaint, and the tone-identity
 * benchmarks (evaluate-tones, evaluate-toneaudio) cannot see it: they ask
 * "which tone was this?", not "would the learner have been told they were
 * right?". This asks the second question, end to end through the same code the
 * app runs, with the false-accept rate beside it as the guardrail — any change
 * that raises acceptance by accepting everything shows up immediately.
 *
 * Two corpora:
 *
 *   Tone Perfect monosyllables — per-speaker (calibrated) feature cache, scored
 *     with matchSyllable against the shipped TONE_MODES. IN-SAMPLE: the modes
 *     were fitted on these six speakers, so this is an upper bound;
 *     build-tone-modes.mjs prints the leave-one-speaker-out equivalent.
 *
 *   ToneAudio two-syllable words — real recordings of native speakers, run
 *     through the phrase trainer's pipeline: sandhi → guided segmentation →
 *     extractSyllableFeatures → scoreUtterance. Scored in both register regimes
 *     the app has users in: CALIBRATED (a reference built from the speaker's own
 *     clips, as after the calibration pass) and FRESH (untrusted register,
 *     unbounded shared shift). Segmentation errors are included deliberately —
 *     they are part of what a real user experiences — so this is an end-to-end
 *     number, not a scorer-only one.
 *
 * False accept, per syllable: the same syllable scored as if the phrase had
 * asked for a different tone at that position (every non-accepted tone, all
 * other positions unchanged). A 'good' there is the app telling a learner they
 * said a tone they did not say.
 *
 * Real errors (drops that include them): deliberate wrong-tone takes, e.g.
 * TongTong's "dian4X2hua4" — asked for 4-4, said 2-4. They are kept out of
 * calibration and out of every native number above, then scored against what
 * was ASKED — single words, doubles (neutral syllables included) and phrases. A 'good' on the syllable said wrong is
 * the app accepting a real error, the measured counterpart of the simulated
 * false-accept rate.
 *
 * VARIANTS lets a candidate scoring change be compared against the shipped one
 * in a single run over identical features.
 *
 * Requires (both gitignored, research/personal data):
 *   .tone-cache/features-all-v<N>-speaker.json   (evaluate-tones.mjs, per-speaker)
 *   a ToneAudio_* drop — newest by default, or TONEAUDIO_DIR. Praat analyses
 *   come from the drop's shared cache (analysis-cache.mjs); clips missing or
 *   stale there are analyzed first, in parallel with TONEAUDIO_JOBS.
 *
 *   node scripts/evaluate-native-acceptance.mjs
 *   TONEAUDIO_DIR=ToneAudio_2026-07-22 node scripts/evaluate-native-acceptance.mjs
 *   NATIVE_LABEL="syllable-slack" node scripts/evaluate-native-acceptance.mjs
 *   NATIVE_VARIANTS="syllableSlack=1,syllableSlack=1.5" node scripts/...   # compare
 *   NATIVE_FIT_PENALTY=5 node scripts/...   # refit contours with a curvature penalty
 *
 * NATIVE_FIT_PENALTY changes feature EXTRACTION (features.js
 * CURVATURE_PENALTY), so it reaches only the ToneAudio half, which is re-fitted
 * from cached Praat analyses here. The Tone Perfect half reads cached
 * coefficients and is unaffected by it.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { FEATURE_CACHE_VERSION } from './lib/corpus-eval.mjs';
import { loadOrExtract, loadErrorTakes } from './lib/segmentation-tune.mjs';
import { resolveToneAudioDir } from './lib/toneaudio-eval.mjs';
import { appendRun } from './lib/bench-log.mjs';
import { SpeakerNormalizer, extractFeatures, setCurvaturePenalty, CURVATURE_PENALTY } from '../docs/single-word/features.js';
import { extractUtteranceFeatures, scoreUtterance } from '../docs/single-word/utterance.js';
import { buildReferences, matchSyllable, sampleCoefs } from '../docs/single-word/tone-match.js';
import { resolveSandhi } from '../docs/single-word/sandhi.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = process.env.NATIVE_LABEL || 'unlabeled run';
const FIT_PENALTY = process.env.NATIVE_FIT_PENALTY !== undefined
  ? Number(process.env.NATIVE_FIT_PENALTY) : CURVATURE_PENALTY;
setCurvaturePenalty(FIT_PENALTY);

/* Candidate scoring options, passed straight through to scoreUtterance /
 * matchUtterance. 'shipped' must stay first and empty. */
const VARIANTS = [
  { name: 'shipped', opts: {} },
  ...(process.env.NATIVE_VARIANTS || '').split(',').filter(Boolean).map(spec => {
    const [key, value] = spec.split('=');
    return { name: spec, opts: { [key]: Number(value) } };
  })
];

/* Reference-building budget for a ToneAudio speaker: kept under
 * SpeakerNormalizer's DECAY_AT_COUNT for the same reason corpus-eval.mjs is. */
const REF_CLIPS = 100;
const REF_FRAMES_PER_SYLLABLE = 3;

const pct = x => (x == null ? '   —  ' : `${(100 * x).toFixed(1)}%`.padStart(6));

/* ------------------------------------------------------ Tone Perfect */

function tonePerfect () {
  const path = join(ROOT, '.tone-cache', `features-all-v${FEATURE_CACHE_VERSION}-speaker.json`);
  if (!existsSync(path)) {
    console.log(`(skipping Tone Perfect: no per-speaker cache at ${path})`);
    return null;
  }
  const recs = JSON.parse(readFileSync(path, 'utf8')).records.filter(r => r.voiced);
  const refs = { 1: buildReferences(1), 2: buildReferences(2), 3: buildReferences(3), 4: buildReferences(4) };

  const out = {};
  for (const tone of [1, 2, 3, 4]) {
    const own = recs.filter(r => r.tone === tone).map(r => matchSyllable(r, refs[tone]));
    const other = recs.filter(r => r.tone !== tone).map(r => matchSyllable(r, refs[tone]));
    out[tone] = {
      n: own.length,
      good: own.filter(m => m.verdict === 'good').length / own.length,
      goodOrClose: own.filter(m => m.verdict !== 'bad').length / own.length,
      falseAccept: other.filter(m => m.verdict === 'good').length / other.length
    };
  }

  console.log('\nTONE PERFECT monosyllables — calibrated, shipped scorer (in-sample upper bound)');
  console.log('         n     good  good+close  wrong-tone accepted');
  for (const t of [1, 2, 3, 4]) {
    const o = out[t];
    console.log(`  T${t} ${String(o.n).padStart(6)}   ${pct(o.good)}     ${pct(o.goodOrClose)}          ${pct(o.falseAccept)}`);
  }
  return out;
}

/* ----------------------------------------------- contour waviness */

/* A direction change counts only once the curve has moved BEND_HYSTERESIS_ST
 * back from its last extreme, so a flat line's numerical wobble is not a bend. */
const BEND_HYSTERESIS_ST = 0.5;

/** Visible bends (turning points) in a fitted contour, as drawn. */
function countBends (coefs) {
  const y = sampleCoefs(coefs);
  let bends = 0;
  let dir = 0;
  let ext = y[0];
  for (let i = 1; i < y.length; i++) {
    if (dir >= 0 && y[i] > ext) { ext = y[i]; if (dir === 0 && ext - y[0] >= BEND_HYSTERESIS_ST) dir = 1; }
    else if (dir <= 0 && y[i] < ext) { ext = y[i]; if (dir === 0 && y[0] - ext >= BEND_HYSTERESIS_ST) dir = -1; }
    if (dir === 1 && ext - y[i] >= BEND_HYSTERESIS_ST) { bends++; dir = -1; ext = y[i]; }
    else if (dir === -1 && y[i] - ext >= BEND_HYSTERESIS_ST) { bends++; dir = 1; ext = y[i]; }
  }
  return bends;
}

function emptyShape () {
  const t = {};
  for (const tone of [1, 2, 3, 4]) t[tone] = { n: 0, bends: [0, 0, 0] };
  return { byTone: t, short: { n: 0, wavy: 0 }, long: { n: 0, wavy: 0 } };
}

/* Short vs long split at the median-ish core length; frames are 5 ms. */
const SHORT_CORE_FRAMES = 30;

function tallyShape (shape, res, surfaceTones) {
  res.syllables.forEach((f, i) => {
    const tone = surfaceTones[i];
    if (!f.voiced || tone < 1 || tone > 4) return;
    const b = Math.min(2, countBends(f.coefs));
    shape.byTone[tone].n++;
    shape.byTone[tone].bends[b]++;
    // "Wavy" = more bends than the tone has: T3 may dip once, T2 may dip
    // before rising; T1 and T4 should be monotone.
    const allowed = (tone === 2 || tone === 3) ? 1 : 0;
    const bucket = (f.vowelCoreFrames || 0) < SHORT_CORE_FRAMES ? shape.short : shape.long;
    bucket.n++;
    if (b > allowed) bucket.wavy++;
  });
}

/* ----------------------------------------------- ToneAudio doubles */

/** Sandhi-resolve a citation tone sequence the way phrases.js does. */
function sandhi (tones) {
  const { surfaceTones, acceptedTones, flags } = resolveSandhi(tones.map(tone => ({ tone })));
  return flags.length ? null : { surfaceTones, acceptedTones };
}

/**
 * A calibrated reference for one speaker, from a stride across their own
 * clips. Each clip is segmented with a throwaway normalizer (segmentation only
 * reads it) and every voiced syllable contributes a few cleaned frames,
 * labelled with its surface tone for the trust gate's tone-diversity check.
 */
function speakerReference (clips) {
  const norm = new SpeakerNormalizer();
  const stride = Math.max(1, Math.floor(clips.length / REF_CLIPS));
  for (let i = 0; i < clips.length; i += stride) {
    const c = clips[i];
    const res = extractUtteranceFeatures(c.analysis, new SpeakerNormalizer(), c.surfaceTones, c.acceptedTones);
    if (!res.voiced) continue;
    res.syllables.forEach((f, k) => {
      if (!f.voiced || !f.referenceFrames?.length) return;
      const take = Math.max(1, Math.ceil(f.referenceFrames.length / REF_FRAMES_PER_SYLLABLE));
      norm.add(f.referenceFrames.filter((_v, j) => j % take === 0), c.surfaceTones[k]);
    });
  }
  norm.markCalibrated();
  return norm;
}

function emptyTally () {
  const t = {};
  for (const tone of [1, 2, 3, 4]) t[tone] = { n: 0, good: 0, close: 0, bad: 0, wrongN: 0, wrongGood: 0 };
  return { byTone: t, clips: 0, allGood: 0, problems: { height: 0, shape: 0, tone: 0 } };
}

function scoreClip (tally, clip, res, opts) {
  const { surfaceTones, acceptedTones } = clip;
  const { verdicts } = scoreUtterance(res.syllables, surfaceTones, acceptedTones, opts);
  let scored = 0;
  let good = 0;
  verdicts.forEach((v, i) => {
    const tone = surfaceTones[i];
    if (tone < 1 || tone > 4 || !['good', 'close', 'bad'].includes(v.verdict)) return;
    const b = tally.byTone[tone];
    b.n++; b[v.verdict]++; scored++;
    if (v.verdict === 'good') good++;
    if (v.problem) tally.problems[v.problem]++;

    // The same syllable, as if another tone had been asked for here.
    for (const wrong of [1, 2, 3, 4]) {
      if (acceptedTones[i].includes(wrong)) continue;
      const s = surfaceTones.slice(); s[i] = wrong;
      const a = acceptedTones.map(x => x.slice()); a[i] = [wrong];
      const w = scoreUtterance(res.syllables, s, a, opts).verdicts[i];
      tally.byTone[wrong].wrongN++;
      if (w.verdict === 'good') tally.byTone[wrong].wrongGood++;
    }
  });
  if (scored === surfaceTones.filter(t => t >= 1 && t <= 4).length && scored > 0) {
    tally.clips++;
    if (good === scored) tally.allGood++;
  }
}

async function loadDoubles () {
  const dir = resolveToneAudioDir(process.env.TONEAUDIO_DIR);
  if (!dir || !existsSync(dir)) {
    console.log('(skipping ToneAudio: no ToneAudio_* drop found and TONEAUDIO_DIR not set)');
    return null;
  }
  console.log(`\nToneAudio corpus: ${dir}`);
  const jobs = Math.max(1, parseInt(process.env.TONEAUDIO_JOBS || '1', 10));
  // loadOrExtract serves correctly produced takes only, in path order.
  const native = (await loadOrExtract(dir, { jobs, log: m => console.log(`  ${m}`) }))
    .filter(r => r.voiced && r.analysis)
    .map(r => ({ ...r, ...sandhi(r.targetTones) }))
    .filter(r => r.surfaceTones);
  // Calibration is what the app would have after a calibration pass: the
  // speaker's own correct, quiet takes.
  const calibrations = {};
  for (const speaker of [...new Set(native.map(c => c.speaker))].sort()) {
    calibrations[speaker] = speakerReference(native.filter(c => c.speaker === speaker && c.condition === 'Quiet'));
  }
  const errors = (await loadErrorTakes(dir, { jobs, log: m => console.log(`  ${m}`) }))
    .filter(r => r.voiced && r.analysis)
    .map(r => ({ ...r, ...sandhi(r.targetTones) }))
    .filter(r => r.surfaceTones);
  return { dir, native, errors, calibrations };
}

const CONDITIONS = ['Quiet', 'Noisy', 'Unlabeled'];

function toneAudioDoubles ({ native: clips, calibrations }) {
  const results = {};
  const shapes = {};
  for (const speaker of [...new Set(clips.map(c => c.speaker))].sort()) {
    const mine = clips.filter(c => c.speaker === speaker);
    const calibrated = calibrations[speaker];
    for (const condition of CONDITIONS) {
      const set = mine.filter(c => c.condition === condition);
      if (!set.length) continue;
      for (const regime of ['calibrated', 'fresh']) {
        const tallies = VARIANTS.map(() => emptyTally());
        const shape = emptyShape();
        for (const c of set) {
          const norm = regime === 'calibrated' ? calibrated : new SpeakerNormalizer();
          const res = extractUtteranceFeatures(c.analysis, norm, c.surfaceTones, c.acceptedTones);
          if (!res.voiced) continue;
          tallyShape(shape, res, c.surfaceTones);
          VARIANTS.forEach((v, k) => scoreClip(tallies[k], c, res, v.opts));
        }
        shapes[`${speaker}/${condition}/${regime}`] = shape;
        results[`${speaker}/${condition}/${regime}`] = Object.fromEntries(
          VARIANTS.map((v, k) => [v.name, summarize(tallies[k])]));
      }
    }
  }

  console.log('\nTONEAUDIO two-syllable words — native speakers, full phrase pipeline');
  console.log('  per-syllable: good = marked right; wrong acc. = another tone asked for, still marked right');
  for (const [key, byVariant] of Object.entries(results)) {
    console.log(`\n  ${key}`);
    console.log('    variant           words-all-good   syl good  good+close  wrong acc.   ' +
      'T1 good  T2 good  T3 good  T4 good   misses: height/shape/tone');
    for (const [name, s] of Object.entries(byVariant)) {
      console.log(`    ${name.padEnd(18)}${pct(s.allGood).padStart(10)} (${String(s.clips).padStart(3)})` +
        `   ${pct(s.good)}     ${pct(s.goodOrClose)}     ${pct(s.falseAccept)}   ` +
        [1, 2, 3, 4].map(t => pct(s.perTone[t])).join('   ') +
        `     ${s.problems.height}/${s.problems.shape}/${s.problems.tone}`);
    }
  }
  console.log(`\n  CONTOUR SHAPE as drawn (fit penalty ${FIT_PENALTY}; bends counted at ≥${BEND_HYSTERESIS_ST} ST)`);
  console.log('    T1/T4 should show 0 bends; T2/T3 at most 1. "wavy" = more bends than the tone has.');
  console.log('    key                         T1 0/1/2+     T2 0/1/2+     T3 0/1/2+     T4 0/1/2+     wavy short / long core');
  for (const [key, sh] of Object.entries(shapes)) {
    const cells = [1, 2, 3, 4].map(t => {
      const { n, bends } = sh.byTone[t];
      return n ? bends.map(b => Math.round(100 * b / n)).join('/').padEnd(12) : '—'.padEnd(12);
    }).join('  ');
    const w = b => (b.n ? `${pct(b.wavy / b.n)} (${b.n})` : '—');
    console.log(`    ${key.padEnd(26)}  ${cells}  ${w(sh.short)} / ${w(sh.long)}`);
  }
  for (const key of Object.keys(results)) {
    const sh = shapes[key];
    results[key].shape = {
      wavyShort: sh.short.n ? sh.short.wavy / sh.short.n : null,
      wavyLong: sh.long.n ? sh.long.wavy / sh.long.n : null,
      bendsByTone: Object.fromEntries([1, 2, 3, 4].map(t => [t, sh.byTone[t].bends]))
    };
  }
  return results;
}

/* ------------------------------------------------ real errors */

/**
 * Deliberate wrong-tone takes, scored against what was ASKED, through the path
 * the app would use: single words as the single-word app scores them
 * (extractFeatures → matchSyllable against the asked tone), anything longer as
 * the phrase trainer does (sandhi → guided segmentation → scoreUtterance).
 *
 * Per syllable said wrong: caught (close/bad) or accepted (good)? Per take:
 * was the learner told every scored syllable was right? Syllables said
 * correctly inside those takes are tallied too — rejections there are false
 * alarms. Two kinds of "error" the app cannot see are counted apart, not as
 * misses: a said tone the app accepts at that position anyway (a sandhi
 * alternative), and an error ON a syllable asked as neutral, which the app
 * never scores by design (utterance.js).
 */
function emptyErrorTally () {
  return { takes: 0, takeAccepted: 0, wrong: 0, wrongGood: 0, wrongClose: 0, wrongBad: 0,
    right: 0, rightGood: 0, onNeutral: 0, neutralOnlyTakes: 0, notAnError: 0, unscored: 0,
    byAsked: Object.fromEntries([1, 2, 3, 4].map(k => [k, { n: 0, good: 0 }])), pairs: {} };
}

/** One error take → per-syllable verdicts against the asked tones. */
function errorVerdicts (c, norm, opts) {
  if (c.surfaceTones.length === 1) {
    const f = extractFeatures(c.analysis, norm);
    const tone = c.surfaceTones[0];
    if (tone === 0) return [{ verdict: 'neutral' }];
    const m = f.voiced ? matchSyllable(f, buildReferences(tone), opts) : null;
    return [{ verdict: m ? m.verdict : 'uncertain' }];
  }
  const res = extractUtteranceFeatures(c.analysis, norm, c.surfaceTones, c.acceptedTones);
  if (!res.voiced) return null;
  return scoreUtterance(res.syllables, c.surfaceTones, c.acceptedTones, opts).verdicts;
}

function tallyErrorTake (t, c, verdicts, row) {
  if (!verdicts || !verdicts.every(x => ['good', 'close', 'bad', 'neutral'].includes(x.verdict))) {
    t.unscored++;
    return;
  }
  let scoredErrors = 0;
  let neutralErrors = 0;
  verdicts.forEach((x, i) => {
    const asked = c.surfaceTones[i];
    const said = c.saidTones[i];
    const isError = said !== c.targetTones[i];
    if (asked === 0) { if (isError) { t.onNeutral++; neutralErrors++; } return; }
    if (isError && c.acceptedTones[i].includes(said)) { t.notAnError++; return; }
    if (!isError) { t.right++; if (x.verdict === 'good') t.rightGood++; return; }
    scoredErrors++;
    t.wrong++;
    if (x.verdict === 'good') t.wrongGood++;
    else if (x.verdict === 'close') t.wrongClose++;
    else t.wrongBad++;
    t.byAsked[asked].n++;
    if (x.verdict === 'good') t.byAsked[asked].good++;
    const key = `${asked}→${said}`;
    t.pairs[key] = t.pairs[key] || { n: 0, good: 0 };
    t.pairs[key].n++;
    if (x.verdict === 'good') t.pairs[key].good++;
    if (row) row({ pos: i + 1, verdict: x.verdict, problem: x.problem || '' });
  });
  if (!scoredErrors) { if (neutralErrors) t.neutralOnlyTakes++; return; }
  t.takes++;
  if (verdicts.every(x => x.verdict === 'good' || x.verdict === 'neutral')) t.takeAccepted++;
}

function realErrors ({ errors, calibrations }) {
  const out = {};
  const rows = [];
  const cats = ['single', 'double', 'phrase'];
  for (const speaker of [...new Set(errors.map(c => c.speaker))].sort()) {
    for (const cat of cats) {
      const takes = errors.filter(e => e.speaker === speaker && e.cat === cat);
      if (!takes.length) continue;
      for (const regime of ['calibrated', 'fresh']) {
        if (regime === 'calibrated' && !calibrations[speaker]) continue;
        const byVariant = {};
        for (const v of VARIANTS) {
          const t = emptyErrorTally();
          for (const c of takes) {
            const norm = regime === 'calibrated' ? calibrations[speaker] : new SpeakerNormalizer();
            const logRow = v.name === 'shipped' && regime === 'calibrated'
              ? r => rows.push({ speaker, token: c.token, asked: c.targetTones.join(''), said: c.saidTones.join(''), ...r })
              : null;
            tallyErrorTake(t, c, errorVerdicts(c, norm, v.opts), logRow);
          }
          byVariant[v.name] = t;
        }
        out[`${speaker}/${cat}/${regime}`] = byVariant;
      }
    }
  }

  console.log('\nREAL ERRORS — deliberate wrong-tone takes, scored against the tone ASKED for');
  console.log('  caught = syllable said wrong marked close/bad;  accepted = marked good (a real false accept)');
  console.log('  single words via the single-word app path; doubles/phrases via the phrase pipeline (segmentation errors included)');
  for (const [key, byVariant] of Object.entries(out)) {
    console.log(`\n  ${key}`);
    console.log('    variant           takes  told "all good"   wrong syl  accepted  close    bad    ' +
      'right syl good   by asked tone (accepted/n)');
    for (const [name, t] of Object.entries(byVariant)) {
      const byAsked = [1, 2, 3, 4].map(k => `T${k} ${t.byAsked[k].good}/${t.byAsked[k].n}`).join('  ');
      const of = (n, d) => pct(d ? n / d : null);
      console.log(`    ${name.padEnd(18)}${String(t.takes).padStart(5)}   ${of(t.takeAccepted, t.takes)}` +
        `          ${String(t.wrong).padStart(4)}    ${of(t.wrongGood, t.wrong)}  ${of(t.wrongClose, t.wrong)} ${of(t.wrongBad, t.wrong)}` +
        `    ${of(t.rightGood, t.right)} (${String(t.right).padStart(3)})   ${byAsked}`);
    }
    const s = byVariant.shipped;
    console.log('    shipped, by asked→said: ' + Object.entries(s.pairs).sort().map(([k, p]) => `${k} ${p.good}/${p.n}`).join('  '));
    if (s.onNeutral || s.notAnError || s.unscored) {
      console.log(`    not scorable as errors: ${s.onNeutral} error syllables asked as neutral (never scored; ` +
        `${s.neutralOnlyTakes} takes had no other error), ${s.notAnError} sandhi-allowed, ${s.unscored} takes unvoiced/uncertain`);
    }
  }
  if (process.env.NATIVE_ERROR_ROWS) {
    console.log('\n  per error syllable (shipped, calibrated):');
    for (const r of rows) {
      console.log(`    ${r.speaker.padEnd(9)} ${r.token.padEnd(26)} asked ${r.asked.padEnd(10)} said ${r.said.padEnd(10)} ` +
        `syl ${r.pos}  ${r.verdict}${r.problem ? ' (' + r.problem + ')' : ''}`);
    }
  }

  const summary = {};
  for (const [key, byVariant] of Object.entries(out)) {
    summary[key] = Object.fromEntries(Object.entries(byVariant).map(([name, t]) => [name, {
      takes: t.takes, takeAccepted: t.takes ? t.takeAccepted / t.takes : null,
      wrongSyllables: t.wrong, accepted: t.wrong ? t.wrongGood / t.wrong : null,
      close: t.wrong ? t.wrongClose / t.wrong : null, bad: t.wrong ? t.wrongBad / t.wrong : null,
      rightSyllables: t.right, rightSyllablesGood: t.right ? t.rightGood / t.right : null,
      onNeutral: t.onNeutral, notAnError: t.notAnError, unscored: t.unscored,
      byAsked: t.byAsked, pairs: t.pairs
    }]));
  }
  return summary;
}

function summarize (t) {
  const tot = k => [1, 2, 3, 4].reduce((a, tone) => a + t.byTone[tone][k], 0);
  const n = tot('n');
  return {
    clips: t.clips,
    allGood: t.clips ? t.allGood / t.clips : null,
    good: n ? tot('good') / n : null,
    goodOrClose: n ? (tot('good') + tot('close')) / n : null,
    falseAccept: tot('wrongN') ? tot('wrongGood') / tot('wrongN') : null,
    perTone: Object.fromEntries([1, 2, 3, 4].map(tone =>
      [tone, t.byTone[tone].n ? t.byTone[tone].good / t.byTone[tone].n : null])),
    problems: t.problems
  };
}

/* ------------------------------------------------------------------ */

console.log('='.repeat(64));
console.log('Native acceptance — does the app tell native speakers they are right?');
console.log('='.repeat(64));
const tp = tonePerfect();
const doubles = await loadDoubles();
const ta = doubles ? toneAudioDoubles(doubles) : null;
const re = doubles && doubles.errors.length ? realErrors(doubles) : null;

appendRun({
  label: LABEL, corpus: 'native-acceptance', featureCacheVersion: FEATURE_CACHE_VERSION,
  fitPenalty: FIT_PENALTY, toneAudioDir: doubles ? doubles.dir : null,
  variants: VARIANTS.map(v => v.name), tonePerfect: tp, toneAudioDouble: ta, realErrors: re
});
