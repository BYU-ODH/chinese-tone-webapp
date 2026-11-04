/*
 * Pitch-correction end-to-end test, on REAL recordings.
 *
 * The feature's claim is narrow and worth stating precisely: "this is your
 * own voice, moved only as far as it takes to land inside the band you were
 * just shown." Everything here checks that claim by pushing the corrected
 * audio back through the unmodified analysis pipeline — the same one that
 * scored the original — rather than by inspecting the pitch points we asked
 * for. That closes the loop through PSOLA, so it fails if the resynthesis
 * ignores the tier, if the tier is laid over the wrong time span, or if the
 * correction is computed in the wrong coordinates.
 *
 *   1. TRACKING. The audio carries the contour that was requested.
 *   2. INSIDE THE BAND. Re-measured over the same window and at the same
 *      shift the canvas drew it at, each corrected syllable's line lies inside
 *      the 'good' band of the reference it was scored against.
 *   3. MINIMAL. Syllables scored 'good' are not touched, and a corrected
 *      syllable whose height was already inside the band keeps its height —
 *      the learner's register survives (pitch-correct.js header).
 *   4. NOTHING ELSE MOVED. Duration, sample rate and voicing preserved.
 *   5. VERDICTS DON'T REGRESS.
 *
 * Scoring is the app's: sandhi-resolved tones, scoreUtterance() (tone-match.js
 * geometry, per-syllable slack included), and the matches it returns.
 *
 * Run from the project root:
 *   node test_pitch_correct.mjs
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

import { createPraatWasm } from '/Users/rob/repos/praat.github.io/wasm/js/praat-wasm.mjs';
import {
  buildAnalysisScript, parseAnalysisOutput, buildResynthesisScript
} from './docs/single-word/praat-analysis.js';
import {
  SpeakerNormalizer, prepUtterance, extractSyllableFeatures,
  legendreFit, movingAverage
} from './docs/single-word/features.js';
import {
  extractUtteranceFeatures, scoreUtterance, commitUtteranceToNormalizer
} from './docs/single-word/utterance.js';
import { sampleCoefs, matchSyllable } from './docs/single-word/tone-match.js';
import { resolveSandhi } from './docs/single-word/sandhi.js';
import { buildCorrectedPitchPoints } from './docs/single-word/pitch-correct.js';
import { buildManifest } from './scripts/lib/pinyin-segment.mjs';

const CORPUS = './ToneAudio_2026-07-22';
const RESYNTH_PATH = '/tmp/corrected.wav';
const CLIPS_PER_SPEAKER = 14;

/* praat-wasm chatters on stderr for every object it reads. */
function quiet (fn) {
  const w = process.stderr.write.bind(process.stderr);
  process.stderr.write = () => true;
  try { return fn(); } finally { process.stderr.write = w; }
}

function analyze (praat, path) {
  const ab = readFileSync(path);
  const sound = quiet(() => praat.readAudio(
    ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength), '/tmp/clip.mp3'));
  if (!sound || sound.id == null) return null;
  const analysis = parseAnalysisOutput(praat.run(buildAnalysisScript(sound.id)));
  praat.removeAll();
  return analysis;
}

/** Run the resynthesis script and hand back the WAV bytes, as the engine does. */
function resynthesize (praat, wavBytes, points) {
  const sound = quiet(() => praat.readAudio(
    wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength),
    '/tmp/resynth-in.wav'));
  if (!sound || sound.id == null) throw new Error('readAudio failed');
  praat.run(buildResynthesisScript(sound.id, points, RESYNTH_PATH));
  const out = praat.getFile(RESYNTH_PATH);
  praat.removeAll();
  return out;
}

/** Praat can read the mp3 directly; get a WAV copy to manipulate. */
function toWav (praat, path) {
  const ab = readFileSync(path);
  const sound = quiet(() => praat.readAudio(
    ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength), '/tmp/clip.mp3'));
  praat.run(`selectObject: ${sound.id}\nSave as WAV file: "/tmp/asis.wav"\n`);
  const bytes = praat.getFile('/tmp/asis.wav');
  praat.removeAll();
  return bytes;
}

function voicedFrames (analysis) {
  return analysis.pitch.values.filter(v => Number.isFinite(v) && v > 0).length;
}

/*
 * Fit the app's own Legendre decomposition to a recording's F0 over an
 * explicit time window, in absolute terms (values are 12*log2(Hz), so c0/12
 * is the window's mean log2 Hz and c1..c3 are the shape in semitones).
 *
 * The window is supplied rather than re-derived, and that is the point.
 * extractSyllableFeatures picks its fit window — the vowel core — using
 * intensity AND harmonicity, and PSOLA perturbs harmonicity, so re-running
 * the core finder on the corrected audio returns a DIFFERENT, shorter window
 * than the one the target was laid over (38 frames → 25 on a clip we
 * measured). Fitting a five-semitone fall over two thirds of its own domain
 * reports a three-semitone fall, and the test would be measuring the core
 * finder's sensitivity to resynthesis rather than whether the correction
 * worked. Holding the window fixed at the one pitch-correct.js targeted asks
 * the question that matters: over this stretch of time, does the audio now
 * carry the contour we asked for?
 */
/*
 * Fraction of frames in a window the tracker called voiced. PSOLA can only
 * retime pulses that exist: a stretch the tracker mostly couldn't find F0 in
 * has little periodic content to move, and the resynthesis leaves it as-is.
 * This separates "the correction failed" from "there was nothing to correct".
 */
function voicedFraction (analysis, startSec, endSec) {
  const { n, dx, x1, values } = analysis.pitch;
  let total = 0, voiced = 0;
  for (let k = 0; k < n; k++) {
    const t = x1 + k * dx;
    if (t < startSec || t > endSec) continue;
    total++;
    if (Number.isFinite(values[k]) && values[k] > 0) voiced++;
  }
  return total ? voiced / total : 0;
}

/*
 * Frame-level agreement between what we asked Praat to synthesize and what
 * the audio measures back as, in semitones, over one time window.
 *
 * This is the sharpest available test of the feature, and the only one that
 * depends on nothing but the pitch points and the re-analysis: no Legendre
 * fit, no vowel-core re-derivation, no classifier. If the tier were ignored,
 * laid over the wrong span, or anchored wrongly, this diverges immediately.
 *
 * Reported as a median because the tracker's OWN octave errors show up here
 * as a minority of frames sitting exactly ±12 ST off — a measurement
 * failure on creaky audio, not a synthesis failure — and those are counted
 * separately rather than allowed to swamp the statistic.
 */
function trackingError (after, points, startSec, endSec) {
  const { n, dx, x1, values } = after.pitch;
  const wanted = new Map(points.map(pt => [Math.round(pt.time / dx), pt.hz]));
  const errs = [];
  let octave = 0;
  for (let k = 0; k < n; k++) {
    const t = x1 + k * dx;
    if (t < startSec || t > endSec) continue;
    const got = values[k];
    const req = wanted.get(Math.round(t / dx));
    if (!req || !Number.isFinite(got) || got <= 0) continue;
    const e = 12 * Math.log2(got / req);
    if (Math.abs(Math.abs(e) - 12) < 1.5) octave++;
    errs.push(Math.abs(e));
  }
  return { median: median(errs), n: errs.length, octaveFrames: octave };
}

/* Mean of the REQUESTED contour over a window, in log2 Hz. Deterministic —
 * it reads the pitch points, not any analysis — so an anchor can be checked
 * without inheriting the fragility of re-fitting a contour full of voicing
 * gaps. Paired with the frame-level tracking check (the audio follows the
 * request), this pins down where the corrected audio actually sits. */
function requestedLevel (points, startSec, endSec) {
  let sum = 0, n = 0;
  for (const pt of points) {
    if (pt.time < startSec || pt.time > endSec) continue;
    sum += Math.log2(pt.hz);
    n++;
  }
  return n ? sum / n : NaN;
}

function fitOverWindow (analysis, startSec, endSec) {
  const { n, dx, x1, values } = analysis.pitch;
  const times = [];
  const vals = [];
  for (let k = 0; k < n; k++) {
    const t = x1 + k * dx;
    if (t < startSec || t > endSec) continue;
    const f = values[k];
    if (Number.isFinite(f) && f > 0) { times.push(t); vals.push(12 * Math.log2(f)); }
  }
  if (times.length < 6) return null;
  // Same 3-point pre-smoothing the app applies before fitting.
  return legendreFit(times, movingAverage(vals, 3), 3);
}

const RANK = { bad: 0, uncertain: 0, close: 1, good: 2 };

/* Per-syllable features over caller-supplied spans — the same extraction the
 * app runs, minus the segmentation search. */
function featuresOverSpans (analysis, spans, normalizer) {
  const prep = prepUtterance(analysis);
  if (!prep.rawSpan) return null;
  const last = analysis.pitch.n - 1;
  const clamp = v => Math.max(0, Math.min(last, v));
  return spans.map(sp => extractSyllableFeatures(
    prep, { start: clamp(sp.start), end: clamp(sp.end) }, normalizer));
}

/* Mean recorded log2 Hz over a window — where the learner's own voice sat. */
function recordedLevel (analysis, startSec, endSec) {
  const { n, dx, x1, values } = analysis.pitch;
  let sum = 0, m = 0;
  for (let k = 0; k < n; k++) {
    const t = x1 + k * dx;
    if (t < startSec || t > endSec) continue;
    if (Number.isFinite(values[k]) && values[k] > 0) { sum += Math.log2(values[k]); m++; }
  }
  return m ? sum / m : NaN;
}

/*
 * Re-measure a syllable's drawn line against the band it was scored in: fit
 * the corrected audio over the ORIGINAL core window, express it in semitones re
 * the same speaker reference, and compare to the matched reference at the same
 * shift. Returns the RMS deviation (semitones) — the verdict's own number.
 */
function bandDeviation (analysis, f, match, refLog) {
  const fit = fitOverWindow(analysis, f.coreStartTime, f.coreEndTime);
  if (!fit || !Number.isFinite(refLog)) return NaN;
  const st = [fit[0] - 12 * refLog, fit[1], fit[2], fit[3]];
  return matchSyllable({ voiced: true, coefs: st, voicedFrameCount: f.voicedFrameCount },
    [match.ref], { shift: match.shift }).rms;
}

/*
 * One case: score a clip, correct it, re-score the corrected audio.
 * `normalizer` is shared across a speaker's clips exactly as it is in a live
 * session, so later clips reach the register-trusted path.
 */
function runCase (praat, entry, normalizer) {
  const { surfaceTones: tones, acceptedTones, flags } =
    resolveSandhi(entry.tones.map(tone => ({ tone })));
  if (flags.length) return { skip: 'ambiguous-sandhi' };
  const analysis = analyze(praat, entry.path);
  if (!analysis) return { skip: 'unreadable' };

  const res = extractUtteranceFeatures(analysis, normalizer, tones, acceptedTones);
  if (!res.voiced) return { skip: res.reason };

  const { verdicts, matches } = scoreUtterance(res.syllables, tones, acceptedTones);
  const refLogs = res.syllables.map(f => (f && f.voiced ? normalizer.referenceLogF0(f.medianHz) : null));

  // Built BEFORE the normalizer is committed, exactly as the component does,
  // so the correction is computed in the register the attempt was scored in.
  const correction = buildCorrectedPitchPoints(analysis, res, matches, normalizer);
  const goodSyllables = verdicts.map((v, i) => (v.verdict === 'good' ? i : -1)).filter(i => i >= 0);
  if (!correction) {
    commitUtteranceToNormalizer(normalizer, res.syllables, tones);
    return { skip: goodSyllables.length ? 'all-good' : 'nothing-correctable' };
  }

  const corrected = resynthesize(praat, toWav(praat, entry.path), correction.points);

  // Re-measure the corrected audio against the SAME normalizer state the
  // original was scored against — hence before the commit below.
  const soundBack = quiet(() => praat.readAudio(
    corrected.buffer.slice(corrected.byteOffset, corrected.byteOffset + corrected.byteLength),
    '/tmp/back.wav'));
  const after = parseAnalysisOutput(praat.run(buildAnalysisScript(soundBack.id)));
  praat.removeAll();

  // Measured over the ORIGINAL spans, NOT by re-running guided segmentation:
  // re-segmenting would move the boundaries, and "before" and "after" would
  // describe different stretches of audio. The resynthesis preserves length
  // and frame grid exactly (asserted below).
  const afterFeatures = featuresOverSpans(after, res.spans, normalizer);
  const verdictsAfter = afterFeatures &&
    scoreUtterance(afterFeatures, tones, acceptedTones).verdicts;

  const describe = (i, corrected) => {
    const f = res.syllables[i];
    const m = matches[i];
    const w = [f.coreStartTime, f.coreEndTime];
    const track = trackingError(after, correction.points, w[0], w[1]);
    return {
      index: i,
      tone: m ? m.ref.tone : tones[i],
      corrected,
      periodicity: voicedFraction(analysis, w[0], w[1]),
      trackErr: track.median,
      trackFrames: track.n,
      octaveFrames: track.octaveFrames,
      // Requested level over the core vs where the app measured the learner
      // (the fit's c0 — what the canvas drew; the raw frame mean would count
      // the creak and octave frames the fit filters out as "height").
      levelMoveSt: 12 * (requestedLevel(correction.points, w[0], w[1]) -
        (refLogs[i] + f.coefs[0] / 12)),
      recordedMoveSt: 12 * (requestedLevel(correction.points, w[0], w[1]) - recordedLevel(analysis, w[0], w[1])),
      heightInside: m ? Math.abs(m.heightOffset) <= 0.7 * m.ref.tolerance.good : null,
      goodTol: m ? m.ref.tolerance.good : NaN,
      devBefore: m ? m.rms : NaN,
      devAfter: m ? bandDeviation(after, f, m, refLogs[i]) : NaN,
      adjust: correction.adjustments[i],
      verdictBefore: verdicts[i] ? verdicts[i].verdict : null,
      verdictAfter: verdictsAfter && verdictsAfter[i] ? verdictsAfter[i].verdict : null
    };
  };

  const syllables = correction.correctedSyllables.map(i => describe(i, true));
  const untouched = goodSyllables.map(i => describe(i, false));

  commitUtteranceToNormalizer(normalizer, res.syllables, tones);

  return {
    token: entry.token,
    syllables,
    untouched,
    durBefore: analysis.duration,
    durAfter: after.duration,
    srBefore: analysis.sampleRate,
    srAfter: after.sampleRate,
    voicedBefore: voicedFrames(analysis),
    voicedAfter: voicedFrames(after)
  };
}

function median (xs) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1] : NaN;
}

async function main () {
  const manifest = buildManifest(CORPUS)
    .filter(e => e.cat === 'double' && e.condition === 'Quiet' &&
                 e.tones.every(t => t >= 1 && t <= 4));
  if (manifest.length === 0) {
    console.log('No usable clips found under ' + CORPUS + ' — skipping.');
    process.exit(0);
  }

  const bySpeaker = new Map();
  for (const e of manifest) {
    if (!bySpeaker.has(e.speaker)) bySpeaker.set(e.speaker, []);
    bySpeaker.get(e.speaker).push(e);
  }

  console.log('Booting praat-wasm…');
  const praat = await createPraatWasm();
  console.log('Ready.\n');

  const clips = [];
  let allGood = 0;
  for (const [speaker, list] of bySpeaker) {
    console.log(`=== ${speaker} ===`);
    const normalizer = new SpeakerNormalizer();
    for (const entry of list.slice(0, CLIPS_PER_SPEAKER)) {
      const r = runCase(praat, entry, normalizer);
      if (r.skip) {
        if (r.skip === 'all-good') allGood++;
        console.log(`  ${entry.token}: ${r.skip === 'all-good' ? 'all good — left as recorded' : 'skipped (' + r.skip + ')'}`);
        continue;
      }
      clips.push(r);
      const per = r.syllables.map(sy =>
        `T${sy.tone} rms ${sy.devBefore.toFixed(2)}→${sy.devAfter.toFixed(2)} (≤${sy.goodTol}) ` +
        `moved ${sy.adjust.meanAbsSt.toFixed(2)}ST ${sy.verdictBefore}→${sy.verdictAfter}`);
      const kept = r.untouched.map(sy => `T${sy.tone} good, untouched`);
      console.log(`  ${r.token.padEnd(12)} | ${[...per, ...kept].join(' | ')}`);
    }
    console.log();
  }

  const syls = clips.flatMap(c => c.syllables.map(sy => ({ ...sy, token: c.token })));
  const kept = clips.flatMap(c => c.untouched.map(sy => ({ ...sy, token: c.token })));
  const measured = syls.filter(sy => Number.isFinite(sy.devAfter));

  console.log('periodicity   n   median tracking err   median rms after');
  for (const [lo, hi] of [[0, 0.5], [0.5, 0.8], [0.8, 0.95], [0.95, 1.01]]) {
    const g = measured.filter(sy => sy.periodicity >= lo && sy.periodicity < hi);
    if (!g.length) continue;
    console.log(`  ${lo.toFixed(2)}-${hi.toFixed(2)}  ${String(g.length).padStart(3)}` +
      `   ${median(g.map(sy => sy.trackErr)).toFixed(2)} ST`.padStart(21) +
      `   ${median(g.map(sy => sy.devAfter)).toFixed(2)} ST`.padStart(18));
  }
  const octFrames = syls.reduce((n, sy) => n + sy.octaveFrames, 0);
  const allFrames = syls.reduce((n, sy) => n + sy.trackFrames, 0);
  console.log(`\ntracker octave errors on the corrected audio: ` +
    `${octFrames}/${allFrames} frames (${(100 * octFrames / allFrames).toFixed(1)}%)`);
  console.log(`clips left as recorded because every syllable was already good: ${allGood}`);
  console.log(`mean change applied to corrected syllables: ` +
    `${median(syls.map(sy => sy.adjust.meanAbsSt)).toFixed(2)} ST median ` +
    `(largest single frame ${Math.max(...syls.map(sy => sy.adjust.maxAbsSt)).toFixed(2)} ST)\n`);

  /* ------------------------------ assertions ------------------------------ */
  let pass = 0, fail = 0;
  const check = (name, ok, detail) => {
    if (ok) { pass++; console.log(`PASS  ${name}`); }
    else { fail++; console.log(`FAIL  ${name}${detail ? '\n        ' + detail : ''}`); }
  };

  console.log('='.repeat(70));
  check(`corrected ${syls.length} syllables across ${clips.length} clips`, syls.length >= 10);
  const tooQuiet = syls.filter(sy => sy.periodicity < 0.5);
  check('no syllable below the periodicity gate was offered a correction',
    tooQuiet.length === 0,
    tooQuiet.map(sy => `${sy.token}[${sy.index}] ${(100 * sy.periodicity).toFixed(0)}% voiced`).join('; '));
  check('every corrected syllable is still measurable afterwards',
    measured.length === syls.length,
    `${syls.length - measured.length} became unmeasurable`);

  // 1. The audio carries the contour it was asked to carry.
  const trackMedian = median(syls.map(sy => sy.trackErr));
  check(`median frame-level tracking error ≤ 0.5 ST (got ${trackMedian.toFixed(2)})`,
    trackMedian <= 0.5);
  const offTrack = syls.filter(sy => sy.trackErr > 1.5);
  check('≥95% of syllables track the requested contour within 1.5 ST',
    offTrack.length <= 0.05 * syls.length,
    offTrack.map(sy => `${sy.token}[${sy.index}] T${sy.tone} ${sy.trackErr.toFixed(2)} ST` +
      ` (voiced ${(100 * sy.periodicity).toFixed(0)}%)`).join('; '));

  // 2. Re-measured, the corrected line is inside the band it was scored in.
  //    A syllable whose re-analysis has octave-off frames is excluded: those
  //    frames are the tracker failing on the corrected audio (see
  //    trackingError), and a Legendre fit through an octave jump measures the
  //    jump, not the correction. Excluded syllables are listed, not hidden.
  const octaveHit = measured.filter(sy => sy.octaveFrames > 0);
  if (octaveHit.length) {
    console.log(`      (in-band check excludes ${octaveHit.length} with tracker octave errors after: ` +
      octaveHit.map(sy => `${sy.token}[${sy.index}] T${sy.tone} ${sy.octaveFrames} frames`).join('; ') + ')');
  }
  const bandable = measured.filter(sy => sy.octaveFrames === 0);
  const outside = bandable.filter(sy => sy.devAfter > sy.goodTol);
  check(`≥90% of corrected syllables re-measure inside their 'good' band ` +
    `(${bandable.length - outside.length}/${bandable.length})`,
    outside.length <= 0.1 * bandable.length,
    outside.slice(0, 8).map(sy => `${sy.token}[${sy.index}] T${sy.tone} ` +
      `${sy.devBefore.toFixed(2)}→${sy.devAfter.toFixed(2)} (≤${sy.goodTol})`).join('; '));

  //    And a BAD syllable is actually fixed, not just nudged to the band edge:
  //    it goes onto the reference line (pitch-correct.js BAD_CORRECTION_MARGIN).
  const wasBad = measured.filter(sy => sy.verdictBefore === 'bad');
  const badBefore = median(wasBad.map(sy => sy.devBefore));
  const badAfter = median(wasBad.map(sy => sy.devAfter));
  check(`syllables scored bad (${wasBad.length}) end up ≥3× closer ` +
    `(${badBefore.toFixed(2)} → ${badAfter.toFixed(2)} ST)`,
    wasBad.length > 0 && badAfter * 3 <= badBefore);

  // 3. Minimal. Good syllables are not moved; corrected ones whose height was
  //    already inside the band keep it.
  const keptMoved = kept.filter(sy => Math.abs(sy.recordedMoveSt) > 0.3 || sy.trackErr > 0.5);
  check(`syllables already scored good are left as recorded (${kept.length})`,
    keptMoved.length === 0,
    keptMoved.slice(0, 8).map(sy => `${sy.token}[${sy.index}] moved ${sy.recordedMoveSt.toFixed(2)} ST`).join('; '));
  const heightFine = measured.filter(sy => sy.heightInside);
  const heightMoved = heightFine.filter(sy => Math.abs(sy.levelMoveSt) > 1.0);
  check(`a shape-only fix keeps the learner's own pitch height (${heightFine.length} syllables, ±1 ST)`,
    heightMoved.length <= 0.05 * Math.max(1, heightFine.length),
    heightMoved.slice(0, 8).map(sy => `${sy.token}[${sy.index}] T${sy.tone} moved ${sy.levelMoveSt.toFixed(2)} ST`).join('; '));

  // 4. Nothing but pitch moved.
  const retimed = clips.filter(c => Math.abs(c.durAfter - c.durBefore) > 0.01);
  check('duration preserved (±10 ms)', retimed.length === 0,
    retimed.map(c => `${c.token} ${c.durBefore.toFixed(3)}→${c.durAfter.toFixed(3)}`).join('; '));
  const resampled = clips.filter(c => c.srAfter !== c.srBefore);
  check('sample rate preserved', resampled.length === 0,
    resampled.map(c => `${c.token} ${c.srBefore}→${c.srAfter}`).join('; '));
  // PSOLA re-derives its own pulses, so the voiced-frame count wobbles; a
  // collapse is what this guards against, not a wobble.
  const devoiced = clips.filter(c => c.voicedAfter < 0.8 * c.voicedBefore);
  check('voicing preserved (≥80% of voiced frames survive)', devoiced.length === 0,
    devoiced.map(c => `${c.token} ${c.voicedBefore}→${c.voicedAfter}`).join('; '));

  // 5. Verdicts, asserted only in aggregate: re-scoring re-runs the vowel-core
  //    finder, which PSOLA's harmonicity changes can move (see fitOverWindow).
  const all = [...measured, ...kept];
  const goodBefore = all.filter(sy => sy.verdictBefore === 'good').length;
  const goodAfter = all.filter(sy => sy.verdictAfter === 'good').length;
  const regressed = all.filter(sy => RANK[sy.verdictAfter] < RANK[sy.verdictBefore]);
  console.log(`      (re-scoring the corrected audio: ${goodBefore} → ${goodAfter} 'good',` +
    ` ${regressed.length} individually lower)`);
  check(`'good' count rises on re-scoring (${goodBefore} → ${goodAfter} of ${all.length})`,
    goodAfter > goodBefore);

  console.log('='.repeat(70));
  console.log(`Result: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(2); });
