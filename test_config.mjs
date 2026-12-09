/*
 * Regression test for config.js (issue #11): the schema, setConfig()'s
 * validation, and that the engine reads it.
 *
 * Three promises are checked:
 *   1. Every default is the value the engine used before CONFIG existed (the
 *      literals are hard-coded below, copied from the pre-config source), and
 *      the defaults reproduce the pre-config pipeline's output exactly
 *      (GOLDEN was produced by running summary() against that source).
 *   2. setConfig() validates, clamps and notifies as documented.
 *   3. Every alternative approach runs end to end on synthesized input and
 *      changes what it says it changes.
 *
 * No Praat/WASM needed: synthesized analysis structs, as in test_utterance.mjs.
 *
 * Run from the project root:
 *   node test_config.mjs
 */

import {
  PARAMS, GROUPS, GROUP_NOTES, DEFAULTS, CONFIG, setConfig, resetConfig, onConfigChange,
  configDiff, isActive, requiredAction
} from './docs/single-word/config.js';
import { SpeakerNormalizer, extractFeatures, setCurvaturePenalty, CURVATURE_PENALTY } from './docs/single-word/features.js';
import { buildReferences, matchSyllable, MAX_SHIFT_ST, SYLLABLE_SLACK_ST } from './docs/single-word/tone-match.js';
import { explainMatch } from './docs/single-word/feedback.js';
import { classify } from './docs/single-word/classifier.js';
import { extractUtteranceFeatures, scoreUtterance } from './docs/single-word/utterance.js';
import {
  buildCorrectedPitchPoints, buildCorrectedPitchPointsForSyllable, allScoredGood
} from './docs/single-word/pitch-correct.js';
import {
  buildAnalysisScript, buildResynthesisScript, PITCH_FLOOR_HZ, PITCH_CEILING_HZ
} from './docs/single-word/praat-analysis.js';
import { renderSyllable } from './docs/single-word/viz.js';

let failures = 0;
function check (cond, msg) {
  if (cond) { console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); }
}
function section (name) { console.log(`\n${name}`); }

/* ------------------------------------------------------------------ */
/*  Synthesized input                                                   */
/* ------------------------------------------------------------------ */

const DX = 0.005;
const M = 210;
const st = (s) => M * Math.pow(2, s / 12);
const block = (values, dx = DX, x1 = dx / 2) => ({ n: values.length, dx, x1, values });

function plateau (n, loEdge, hiEdge, taper, peakVal, baseVal) {
  const out = new Array(n).fill(baseVal);
  for (let i = 0; i < n; i++) {
    if (i >= loEdge && i <= hiEdge) { out[i] = peakVal; continue; }
    const d = i < loEdge ? loEdge - i : i - hiEdge;
    if (d <= taper) out[i] = baseVal + (peakVal - baseVal) * (1 - d / taper);
  }
  return out;
}
function combine (n, baseVal, ...humps) {
  const out = new Array(n).fill(baseVal);
  for (const h of humps) for (let i = 0; i < n; i++) out[i] = Math.max(out[i], h[i]);
  return out;
}

/** A wobbly level T1 (frames 20-70), silence, then a falling T4-ish syllable (120-170). */
function twoSyllableAnalysis () {
  const n = 240;
  const pitch = new Array(n).fill(NaN);
  for (let i = 20; i <= 70; i++) pitch[i] = st(5 + 0.6 * Math.sin(i / 4));
  for (let i = 120; i <= 170; i++) pitch[i] = st(4 - 8 * ((i - 120) / 50) + 0.4 * Math.sin(i / 3));
  const intensity = combine(n, 40, plateau(n, 20, 70, 15, 75, 40), plateau(n, 120, 170, 15, 75, 40));
  const harmonicity = new Array(n).fill(15);
  return { duration: n * DX, hnrMean: 15, pitch: block(pitch), intensity: block(intensity), harmonicity: block(harmonicity) };
}

/** One rising syllable with a little jitter. */
function risingAnalysis () {
  const n = 120;
  const pitch = new Array(n).fill(NaN);
  for (let i = 20; i <= 95; i++) pitch[i] = st(-2 + 5 * ((i - 20) / 75) ** 2 + 0.3 * Math.sin(i));
  const intensity = plateau(n, 25, 90, 10, 72, 35);
  const harmonicity = new Array(n).fill(12);
  return { duration: n * DX, hnrMean: 12, pitch: block(pitch), intensity: block(intensity), harmonicity: block(harmonicity) };
}

/** A normalizer past the register trust gate (4 utterances, 4 tones, wide range). */
function trustedNormalizer () {
  const norm = new SpeakerNormalizer();
  for (const [tone, lo, hi] of [[1, 4, 6], [2, -2, 3], [3, -6, -2], [4, 5, -5]]) {
    const vals = [];
    for (let k = 0; k < 40; k++) vals.push(st(lo + (hi - lo) * k / 39));
    norm.add(vals, tone);
  }
  return norm;
}

const r = x => (x == null ? x : Math.round(x * 1e6) / 1e6);

/** Everything the learner is shown, for one phrase and one word in both regimes. */
function summary () {
  const out = {};
  {
    const norm = trustedNormalizer();
    const a = twoSyllableAnalysis();
    const res = extractUtteranceFeatures(a, norm, [1, 2]);
    const sc = scoreUtterance(res.syllables, [1, 2]);
    const corr = buildCorrectedPitchPoints(a, res, sc.matches, norm);
    out.phrase = {
      method: res.segmentation.method,
      spans: res.spans,
      coefs: res.syllables.map(f => f.coefs.map(r)),
      shift: r(sc.shift),
      verdicts: sc.verdicts.map(v => [v.verdict, r(v.rms), v.diagnostic]),
      corr: corr && [corr.points.length, r(corr.points.reduce((s, p) => s + p.hz, 0))]
    };
  }
  for (const trusted of [false, true]) {
    const norm = trusted ? trustedNormalizer() : new SpeakerNormalizer();
    const a = risingAnalysis();
    const f = extractFeatures(a, norm);
    const m = matchSyllable(f, buildReferences(3));
    const why = explainMatch(f, m, { targetTone: 3, classified: classify(3, f) });
    const corr = buildCorrectedPitchPointsForSyllable(a, f, m, norm);
    out[trusted ? 'single' : 'singleFresh'] = {
      coefs: f.coefs.map(r), registerTrusted: f.registerTrusted, onset: r(f.onset), offset: r(f.offset),
      refFrames: f.referenceFrames.length,
      verdict: m.verdict, rms: r(m.rms), shift: r(m.shift), durationOk: m.durationOk,
      why: why.message, corr: corr && corr.points.length
    };
  }
  return out;
}

/* summary() as computed by the engine BEFORE config.js existed. */
const GOLDEN = {"phrase":{"method":"guided","spans":[{"start":20,"end":95},{"start":96,"end":170}],"coefs":[[4.718336,-0.064003,-0.237436,-0.089142],[-0.311808,-4.019715,-0.123253,-0.092933]],"shift":-0.686868,"verdicts":[["good",0.191733,null],["bad",4.337436,"That sounded like tone 4. Tone 2 rises from low to high."]],"corr":[134,32171.710823]},"singleFresh":{"coefs":[0.308593,2.421037,0.760511,-0.031709],"registerTrusted":false,"onset":-1.296032,"offset":2.829979,"refFrames":54,"verdict":"close","rms":1.967081,"shift":-4.101731,"durationOk":false,"why":"That sounded like tone 2. Tone 3 dips low.","corr":80},"single":{"coefs":[-0.638816,2.421037,0.760511,-0.031709],"registerTrusted":true,"onset":-2.243441,"offset":1.882569,"refFrames":54,"verdict":"close","rms":2.28076,"shift":-2,"durationOk":false,"why":"That sounded like tone 2. Tone 3 dips low.","corr":80}};

/** Run fn under a config patch, then restore the defaults. */
function withConfig (patch, fn) {
  setConfig(patch);
  try { return fn(); } finally { resetConfig(); }
}

/* ------------------------------------------------------------------ */

section('1. Every default is the value the engine used before CONFIG');
{
  const OLD = {
    micDsp: false, postRollSec: 0.05, headTrimSec: 0.080, endFadeSec: 0.010, minUsableSec: 0.100,
    minDurationSec: 0.15,
    denoise: true,
    pitchFloorHz: 75, pitchCeilingHz: 600, analysisTimeStep: 0.005, pitchMaxCandidates: 15,
    pitchVeryAccurate: false, pitchSilenceThreshold: 0.01, pitchVoicingThreshold: 0.30,
    pitchOctaveCost: 0.01, pitchOctaveJumpCost: 0.35, pitchVoicedUnvoicedCost: 0.14,
    hnrSilenceThreshold: 0.1, hnrPeriodsPerWindow: 1.0,
    maxBridgeGapSec: 0.10, speechSpanDropDb: 25, speechEdgeHnrFloor: 8, speechEdgeQuietDb: 15,
    segmenter: 'guided', guidedSmoothSec: 0.03, guidedGateFailScore: -1,
    peaksSmoothSec: 0.03, peaksVoicingToleranceFrames: 2, peaksMinProminenceDb: 6,
    vowelCoreDropDb: 15, vowelCoreHnrDrop: 8, vowelCoreErodeCap: 0.4, minCoreFrames: 6,
    minVoicedFrames: 8, minVoicedDurationSec: 0.10, minHnrForScoring: 3, preFitSmoothFrames: 3,
    fitOrder: 'cubic', curvaturePenalty: 0, onsetOffsetFraction: 0.15, registerOutlierSt: 12,
    registerRegime: 'auto', trustMinUtterances: 4, trustMinTones: 2, trustMinRangeSt: 6,
    calibratedMinRangeSt: 3, maxFramesPerUtterance: 30, decayAtCount: 600,
    refFrameEdgeFraction: 0.15, refFrameDbWindow: 10, refFrameOutlierSt: 9,
    verdictModel: 'geometry', classifierGoodScore: 0.72, classifierCloseScore: 0.50,
    scoredContour: 'fit', toleranceScale: 1, maxShiftSt: 2.0, syllableSlackSt: 1.0,
    durationOkMin: 0.6, durationOkMax: 1.8,
    heightMissShapeFactor: 1,
    displayContour: 'fit', displayRangeSt: 10, contourLineWidth: 3,
    closeBandAlpha: 0.45, goodBandAlpha: 1, guideAlpha: 0.55,
    correctionTarget: 'minimal', correctionMargin: 0.7, badCorrectionMargin: 0,
    residualSmoothSec: 0.05, residualMaxSt: 1.0, correctionSmoothSec: 0.025,
    minVoicedFraction: 0.5, resynthTimeStep: 0.01
  };
  const keys = PARAMS.map(p => p.key);
  check(keys.length === Object.keys(OLD).length && keys.every(k => k in OLD),
    `PARAMS covers exactly the ${Object.keys(OLD).length} pinned keys`);
  const wrong = keys.filter(k => DEFAULTS[k] !== OLD[k]);
  check(wrong.length === 0, `every default equals the pre-config value${wrong.length ? ` (wrong: ${wrong})` : ''}`);
  check(keys.every(k => CONFIG[k] === DEFAULTS[k]), 'CONFIG starts at the defaults');
  check(PITCH_FLOOR_HZ === 75 && PITCH_CEILING_HZ === 600 && MAX_SHIFT_ST === 2 &&
    SYLLABLE_SLACK_ST === 1 && CURVATURE_PENALTY === 0, 'exported constants keep their values');
}

section('2. Defaults reproduce the pre-config pipeline exactly');
{
  const now = JSON.stringify(summary());
  check(now === JSON.stringify(GOLDEN), 'phrase + word (fresh and calibrated): features, verdicts, tips, correction');
  if (now !== JSON.stringify(GOLDEN)) console.log(`       got ${now}`);

  // The Praat calls, number for number (0.30 and 0.3 are the same to Praat).
  const norm = s => s.replace(/\d+\.\d+/g, m => String(Number(m)));
  const script = norm(buildAnalysisScript(7));
  for (const line of [
    'To Pitch (ac): 0.005, 75, 15, "no", 0.01, 0.3, 0.01, 0.35, 0.14, 600',
    'To Intensity: 75, 0.005, "yes"',
    'To Harmonicity (cc): 0.005, 75, 0.1, 1'
  ]) check(script.includes(line), `analysis script has: ${line}`);
  check(norm(buildResynthesisScript(7, [{ time: 0, hz: 100 }, { time: 1, hz: 110 }]))
    .includes('To Manipulation: 0.01, 75, 600'), 'resynthesis script has: To Manipulation: 0.01, 75, 600');
}

section('3. Schema is well-formed');
{
  const keys = PARAMS.map(p => p.key);
  check(new Set(keys).size === keys.length, 'keys are unique');
  check(PARAMS.every(p => GROUPS.includes(p.group) && p.label && p.help), 'every param has a known group, a label and help');
  check(GROUPS.every(g => GROUP_NOTES[g]) && Object.keys(GROUP_NOTES).length === GROUPS.length,
    'every group has exactly one note');
  check(PARAMS.every(p => ['rescore', 'reanalyze', 'record'].includes(p.applies)), 'every param says what a change needs');
  const groupOrder = PARAMS.map(p => GROUPS.indexOf(p.group));
  check(groupOrder.every((g, i) => i === 0 || g >= groupOrder[i - 1]), 'PARAMS are listed in pipeline (group) order');
  check(PARAMS.filter(p => p.type === 'number').every(p => p.min <= p.default && p.default <= p.max && p.step > 0),
    'numbers: min <= default <= max, positive step');
  check(PARAMS.filter(p => p.type === 'select').every(p => p.choices.some(c => c.value === p.default)),
    'selects: default is one of the choices');
  check(PARAMS.filter(p => p.when).every(p => {
    const s = PARAMS.find(q => q.key === p.when.key);
    return s && s.type === 'select' && s.choices.some(c => c.value === p.when.value);
  }), '`when` always names a real select and one of its values');
}

section('4. setConfig validates, clamps and notifies');
{
  const seen = [];
  const off = onConfigChange(keys => seen.push(keys));

  check(setConfig({ noSuchKey: 1 }).length === 0 && !('noSuchKey' in CONFIG), 'unknown keys are ignored');
  check(setConfig({ maxShiftSt: 'lots' }).length === 0 && CONFIG.maxShiftSt === 2, 'a non-number is ignored');
  check(setConfig({ denoise: 1 }).length === 0 && CONFIG.denoise === true, 'a non-boolean is ignored');
  check(setConfig({ segmenter: 'magic' }).length === 0 && CONFIG.segmenter === 'guided', 'an unknown select value is ignored');
  check(seen.length === 0, 'rejected changes notify nobody');

  setConfig({ maxShiftSt: 99 });
  check(CONFIG.maxShiftSt === 6, `numbers clamp to max (got ${CONFIG.maxShiftSt})`);
  setConfig({ maxShiftSt: -3 });
  check(CONFIG.maxShiftSt === 0, `numbers clamp to min (got ${CONFIG.maxShiftSt})`);
  setConfig({ minVoicedFrames: 9.4, toleranceScale: '1.5', denoise: 'false' });
  check(CONFIG.minVoicedFrames === 9, 'integer-stepped values are rounded');
  check(CONFIG.toleranceScale === 1.5 && CONFIG.denoise === false, 'form strings are coerced ("1.5", "false")');
  check(seen.length === 3 && seen[2].length === 3, 'each effective setConfig call notifies once, with the changed keys');

  check(setConfig({ toleranceScale: 1.5 }).length === 0 && seen.length === 3, 'setting the current value is not a change');

  const diff = configDiff();
  check(Object.keys(diff).length === 4 && diff.toleranceScale === 1.5 && diff.maxShiftSt === 0 &&
    diff.denoise === false && diff.minVoicedFrames === 9,
    `configDiff lists only non-defaults (got ${JSON.stringify(diff)})`);

  off();
  resetConfig();
  check(seen.length === 3, 'unsubscribed listeners are not called');
  check(Object.keys(configDiff()).length === 0, 'resetConfig restores every default');

  check(requiredAction(['displayRangeSt']) === 'rescore', 'requiredAction: display change -> rescore');
  check(requiredAction(['displayRangeSt', 'pitchFloorHz', 'micDsp']) === 'reanalyze', 'requiredAction: strongest wins');
  check(requiredAction(['micDsp']) === 'record' && requiredAction([]) === null, 'requiredAction: record / nothing');

  const peaksParam = PARAMS.find(p => p.key === 'peaksMinProminenceDb');
  check(!isActive(peaksParam) && isActive(peaksParam, { ...CONFIG, segmenter: 'peaks' }),
    '`when`: a peaks-only param is inactive under guided, active under peaks');
  check(isActive(PARAMS.find(p => p.key === 'segmenter')), 'a param with no `when` is always active');
  setConfig({ peaksMinProminenceDb: 9 });
  check(CONFIG.peaksMinProminenceDb === 9, '`when` does not block setting an inactive param');
  resetConfig();
}

section('5. The engine reads CONFIG at call time; explicit options still win');
{
  withConfig({ pitchFloorHz: 60, pitchVeryAccurate: true }, () => {
    const s = buildAnalysisScript(1);
    check(s.includes('To Pitch (ac): 0.005, 60, 15, "yes"'), 'analysis script picks up a new floor and "very accurate"');
  });
  withConfig({ toleranceScale: 2 }, () => {
    const ref = buildReferences(1)[0];
    check(r(ref.tolerance.good) === r(2 * 2.15) && r(ref.tolerance.close) === r(2 * 3.87), 'toleranceScale scales both radii');
  });

  const norm = trustedNormalizer();
  const f = extractFeatures(risingAnalysis(), norm);
  const refs = buildReferences(3);
  withConfig({ maxShiftSt: 0.5 }, () => {
    check(Math.abs(matchSyllable(f, refs).shift) <= 0.5 + 1e-9, 'matchSyllable uses CONFIG.maxShiftSt');
    check(Math.abs(matchSyllable(f, refs, { maxShift: 2 }).shift - (-2)) < 1e-9, 'an explicit opts.maxShift beats CONFIG');
  });

  withConfig({ curvaturePenalty: 0 }, () => {
    setCurvaturePenalty(20);
    check(CONFIG.curvaturePenalty === 20, 'setCurvaturePenalty() still works (writes CONFIG)');
    const g = extractFeatures(risingAnalysis(), trustedNormalizer());
    check(Math.abs(g.coefs[2]) < Math.abs(f.coefs[2]), 'and the penalty shrinks the fitted bend');
  });

  const n = trustedNormalizer();
  check(n.isRegisterTrusted(), 'synthetic normalizer is trusted at defaults');
  withConfig({ trustMinTones: 4, trustMinRangeSt: 15 }, () => {
    check(!n.isRegisterTrusted(), 'the trust gate reads CONFIG live (same normalizer, stricter bar)');
  });
  const c = n.clone();
  c.add([st(0)], 1);
  check(c.utteranceCount === n.utteranceCount + 1 && c.count !== n.count, 'clone() is independent of the original');
}

section('6. Alternatives run end to end');
{
  // Segmenters.
  for (const [segmenter, method] of [['peaks', 'peaks'], ['even', 'even-split']]) {
    withConfig({ segmenter }, () => {
      const res = extractUtteranceFeatures(twoSyllableAnalysis(), trustedNormalizer(), [1, 2]);
      const sc = scoreUtterance(res.syllables, [1, 2]);
      check(res.segmentation.method === method && res.syllables.length === 2 && sc.verdicts.length === 2,
        `segmenter '${segmenter}' -> method '${res.segmentation.method}', 2 scored syllables`);
    });
  }
  withConfig({ segmenter: 'even' }, () => {
    const res = extractUtteranceFeatures(twoSyllableAnalysis(), trustedNormalizer(), [1, 2]);
    check(res.spans[0].start === 20 && res.spans[1].end === 170 &&
      Math.abs((res.spans[0].end - res.spans[0].start) - (res.spans[1].end - res.spans[1].start)) <= 1,
    'even split halves the voiced span');
  });

  // Verdict model.
  withConfig({ verdictModel: 'classifier' }, () => {
    const res = extractUtteranceFeatures(twoSyllableAnalysis(), trustedNormalizer(), [1, 2]);
    const sc = scoreUtterance(res.syllables, [1, 2]);
    const expect = res.syllables.map((f, i) => classify(sc.verdicts[i].matchedTone, f).verdict);
    check(sc.verdicts.every((v, i) => v.verdict === expect[i] && sc.matches[i].verdict === expect[i]),
      `phrase verdicts come from classify() (${sc.verdicts.map(v => v.verdict)})`);
    const f = extractFeatures(risingAnalysis(), trustedNormalizer());
    check(matchSyllable(f, buildReferences(2)).verdict === classify(2, f).verdict &&
      matchSyllable(f, buildReferences(3)).verdict === classify(3, f).verdict, 'word verdicts come from classify()');
    setConfig({ classifierGoodScore: 0, classifierCloseScore: 0 });
    check(matchSyllable(f, buildReferences(2)).verdict === 'good', 'classifier thresholds are live');
  });

  // Scored contour.
  withConfig({ scoredContour: 'raw' }, () => {
    const f = extractFeatures(risingAnalysis(), trustedNormalizer());
    const raw = matchSyllable(f, buildReferences(2));
    resetConfig();
    const fit = matchSyllable(f, buildReferences(2));
    check(Number.isFinite(raw.rms) && raw.rms !== fit.rms && Math.abs(raw.rms - fit.rms) < 1,
      `raw contour scores close to, but not exactly, the fit (raw ${raw.rms.toFixed(3)} vs fit ${fit.rms.toFixed(3)})`);
    const synthetic = { voiced: true, coefs: [5, 0, 0, 0], voicedFrameCount: 100, registerTrusted: true };
    setConfig({ scoredContour: 'raw' });
    check(matchSyllable(synthetic, buildReferences(1)).verdict === 'good', 'a struct with no core track falls back to the fit');
  });

  // Fit order.
  withConfig({ fitOrder: 'quadratic' }, () => {
    const f = extractFeatures(risingAnalysis(), trustedNormalizer());
    check(f.coefs.length === 4 && f.coefs[3] === 0 && f.coefs[2] !== 0, `quadratic fit is padded with c3 = 0 (${f.coefs.map(x => x.toFixed(2))})`);
    check(matchSyllable(f, buildReferences(2)) !== null, 'and scores normally');
  });

  // Register regime.
  withConfig({ registerRegime: 'shapeOnly' }, () => {
    const f = extractFeatures(risingAnalysis(), trustedNormalizer());
    const m = matchSyllable(f, buildReferences(3));
    check(f.registerTrusted === false && Math.abs(m.shift) > 2, `shape-only: register untrusted even when calibrated, shift unbounded (${m.shift.toFixed(2)})`);
  });

  // Pitch correction target.
  {
    const a = twoSyllableAnalysis();
    const norm = trustedNormalizer();
    const res = extractUtteranceFeatures(a, norm, [1, 2]);
    const sc = scoreUtterance(res.syllables, [1, 2]);
    const minimal = buildCorrectedPitchPoints(a, res, sc.matches, norm);
    withConfig({ correctionTarget: 'centre' }, () => {
      const centre = buildCorrectedPitchPoints(a, res, sc.matches, norm);
      check(sc.verdicts[0].verdict === 'good' && !minimal.correctedSyllables.includes(0) &&
        centre.correctedSyllables.includes(0), "'centre' also corrects the good syllable; 'minimal' leaves it");
      check(!allScoredGood([sc.matches[0]]), "allScoredGood is never true under 'centre'");
    });
    check(allScoredGood([sc.matches[0]]), "allScoredGood is true for a good match under 'minimal'");
  }

  // Display contour: a recording 2D context counts the line segments drawn.
  {
    globalThis.window = { devicePixelRatio: 1 };
    let segments = 0;
    const ctx = new Proxy({}, {
      get: (_t, k) => (k === 'lineTo' ? () => { segments++; } : () => {}),
      set: () => true
    });
    const canvas = { clientWidth: 200, clientHeight: 100, width: 200, height: 100, getContext: () => ctx };
    const norm = trustedNormalizer();
    const f = extractFeatures(risingAnalysis(), norm);
    const ref = buildReferences(2)[0];
    const match = matchSyllable(f, [ref]);
    const count = () => { segments = 0; renderSyllable(canvas, { ref, match, features: f }); return segments; };
    const bandOnly = (() => { segments = 0; renderSyllable(canvas, { ref, match: null, features: null }); return segments; })();
    const fit = count() - bandOnly;
    const raw = withConfig({ displayContour: 'raw' }, count) - bandOnly;
    const both = withConfig({ displayContour: 'both' }, count) - bandOnly;
    check(fit === 40, `'fit' draws the 41-sample scored line (${fit} segments)`);
    check(raw > 0 && raw !== fit && raw === f.displayValues.filter(Number.isFinite).length - 1,
      `'raw' draws the frame track instead (${raw} segments)`);
    check(both === fit + raw, `'both' draws both (${both} segments)`);
  }

  check(JSON.stringify(summary()) === JSON.stringify(GOLDEN), 'after all of the above, defaults still reproduce GOLDEN (no leaked state)');
}

console.log('\n' + '='.repeat(40));
console.log(failures === 0 ? 'All checks passed.' : `${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
