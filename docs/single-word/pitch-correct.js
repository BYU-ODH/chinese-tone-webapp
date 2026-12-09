/*
 * Pitch correction: turn a scored utterance into the time→Hz contour that
 * the learner's own recording SHOULD have had.
 *
 * Pure and DOM-free (like result.js and unlike the component that consumes
 * it), so test_pitch_correct.mjs can run the whole thing headlessly against
 * real corpus audio and measure whether the corrected audio actually hits
 * the target — the only way to know this feature works, since "it sounds
 * right" is not a thing a test suite can assert.
 *
 * ---------------------------------------------------------------------
 * THE SMALLEST CORRECTION THAT WOULD HAVE PASSED
 *
 * The corrected voice is the learner's OWN pitch track, moved only as far as
 * it takes to land inside the 'good' band they were scored against — at the
 * same vertical shift the canvas drew them at. Where the line was already
 * inside the band, nothing moves.
 *
 * This replaced laying the reference centre line over every scored syllable,
 * which native-speaker testing found wanting in exactly the way it should
 * have been predicted to: a production that was already right came back
 * rewritten into the reference speaker's contour (sounding "a little strange"
 * where it changed, and near-identical where it didn't), and in the
 * register-trusted regime its height was pulled to shift 0 even though the
 * canvas had drawn it at up to ±2 ST — the audio and the picture disagreed.
 * Now:
 *   - a syllable scored 'good' is not touched at all;
 *   - a 'close' syllable is moved frame by frame onto the nearest point of
 *     the band (to CONFIG.correctionMargin of its radius, so the result is inside
 *     it, not on its edge), measured in the same shifted coordinates the
 *     canvas uses — so a height miss is corrected as a height change, a shape
 *     miss as a shape change, and the learner's own register is kept;
 *   - a 'bad' syllable is moved onto the reference centre line instead (see
 *     CONFIG.badCorrectionMargin), still at the shift it was drawn at: its shape
 *     is the error, so nudging it to the band edge keeps the error;
 *   - on 'close' syllables the recording's own frame-to-frame detail is kept
 *     on top of the moved line (see CONFIG.residualMaxSt), so the learner's
 *     micro-prosody (jitter, onset perturbations) survives, which is much of
 *     what makes it sound like them.
 *
 * NOT corrected, and left exactly as recorded:
 *   - syllables scored 'good' (see above);
 *   - neutral-tone syllables. There is no validated neutral target (see
 *     classifier.js's tone-0 guard and viz.js's no-band case), so there is
 *     nothing honest to move them to;
 *   - syllables the analyzer couldn't score. If we couldn't measure it we
 *     have no business asserting what it should have been;
 *   - syllables with too little periodic content for PSOLA to retime (see
 *     CONFIG.minVoicedFraction), which would otherwise come back unchanged and
 *     be presented as corrected;
 *   - everything outside the segmented span: leading/trailing silence,
 *     breath, room noise.
 *
 * CONFIG.correctionTarget 'centre' (config.js) restores the old behaviour for
 * comparison: every scored syllable, good ones included, is treated as 'bad'
 * above — moved onto the reference centre line with no micro-detail kept.
 * The tunables below are CONFIG values, read at call time; each comment says
 * why its default is what it is.
 */

import { movingAverage } from './features.js';
import { CONFIG } from './config.js';

/*
 * CONFIG.correctionSmoothSec (25 ms): smoothing window applied to the finished contour before it becomes pitch
 * points. Its real job is the seam between adjacent syllables: two target
 * curves meeting at a boundary can differ by 9+ semitones (T4's -4.3 ST
 * endpoint into T1's +5 ST), and across continuously voiced audio — a nasal
 * coda into the next onset — an instantaneous jump is heard as a click, not
 * as a tone change. 25 ms turns the step into a transition about as fast as
 * a real speaker's, without visibly flattening the polynomials themselves
 * (they are already smooth at this scale). It also lightly de-jitters the
 * UNCORRECTED stretches, which is a free win: frame-level tracker jitter
 * re-imposed through PSOLA sounds rough.
 */

/*
 * CONFIG.correctionMargin (0.7): where inside the band a corrected frame lands, as a fraction of the 'good'
 * radius. Pointwise clipping to r guarantees RMS ≤ r, so any value ≤ 1 would
 * pass; below 1 leaves room for what resynthesis and re-analysis add, so the
 * corrected audio is comfortably inside rather than balanced on the edge.
 */

/*
 * CONFIG.badCorrectionMargin: the same, for a syllable scored 'bad': 0, i.e. onto the reference centre
 * line. The minimal nudge is right for a near miss, where the learner's own
 * shape is mostly correct and only needs pulling in. A bad production's shape
 * is the mistake; clipping it to the band edge hands it back as a clipped copy
 * of itself — a flat T4 came back falling ~5 ST against a ~10 ST reference,
 * still 1.8–3.0 ST off at every point, with corners where the edge took over.
 * It stopped being wrong without audibly becoming right. The height handling
 * (meanDelta) is unchanged, so a bad SHAPE at an acceptable height still keeps
 * the learner's level.
 */

/* Corrected as a 'bad' syllable: onto the centre line, no detail kept. */
const asBad = m => m.verdict === 'bad' || CONFIG.correctionTarget === 'centre';
const marginFor = m => {
  if (CONFIG.correctionTarget === 'centre') return 0;
  return m.verdict === 'bad' ? CONFIG.badCorrectionMargin : CONFIG.correctionMargin;
};

/* Uniform samples over normalized time for the mean-preserving adjustment —
 * the same grid tone-match.js computes its RMS over. */
const MEAN_SAMPLES = 41;

/*
 * What of the recording survives inside a corrected syllable: its frame-to-
 * frame detail around a local running mean (CONFIG.residualSmoothSec), clamped to
 * ±CONFIG.residualMaxSt. That is the micro-prosody — jitter, onset perturbation —
 * that makes a resynthesis sound like its speaker. Anything larger is not
 * prosody but a tracking artifact (a creaky tail read an octave off) or the
 * gap between the raw track and the smoothed, filtered frames the score was
 * fitted to; carrying either through would put the corrected line somewhere
 * other than the band it was corrected into, which is exactly what
 * test_pitch_correct.mjs caught on steep T4 falls. Defaults 50 ms and 1 ST.
 */

/*
 * CONFIG.minVoicedFraction (0.5): a syllable is only correctable if the
 * tracker actually found voice across this fraction of the window being rewritten.
 *
 * PSOLA moves pitch by retiming glottal pulses. Where there are no pulses —
 * a syllable swallowed into creak, a whispered or half-articulated attempt —
 * there is nothing to retime, and the resynthesis hands back audio byte-for-
 * byte identical to the input. The learner then presses "play your corrected
 * voice" and hears their own uncorrected recording, with the app implying it
 * is the fixed version. That is the worst outcome this feature can produce:
 * not a bad correction, but a false one.
 *
 * Measured on real ToneAudio clips (test_pitch_correct.mjs prints the table):
 * above 50% voiced, the corrected audio tracks the requested contour to a
 * median of 0.01-0.19 semitones; the one syllable below it missed by 7.35.
 * The bar is set at the point where the mechanism gives out, not lower —
 * plenty of perfectly correctable syllables have gappy contours, and
 * refusing those would cost the learner feedback for nothing.
 */

/** Legendre orders 0..3 evaluated at tn in [-1, +1]. Same curve as viz.js. */
function legendreAt (coefs, tn) {
  return (coefs[0] || 0)
    + (coefs[1] || 0) * tn
    + (coefs[2] || 0) * (3 * tn * tn - 1) / 2
    + (coefs[3] || 0) * (5 * tn * tn * tn - 3 * tn) / 2;
}

/**
 * Build the corrected pitch contour for one scored utterance.
 *
 * @param {object} analysis   the Praat analysis struct the utterance was
 *   scored from (praat-analysis.js). Only `pitch` and `duration` are read.
 * @param {object} res        extractUtteranceFeatures()'s return value —
 *   needs `.syllables` and `.spans` (frame indices into the pitch grid).
 * @param {Array<object|null>} matches  per syllable, in order: the
 *   matchSyllable() / scoreUtterance() match it was scored with (carries the
 *   matched `ref`, the `shift` it was drawn at, and its `verdict`), or null for
 *   a syllable with no band (neutral tone, unscored).
 * @param {SpeakerNormalizer} normalizer  read-only; never updated here. Places
 *   the learner's fitted contour (semitones re reference) back in Hz.
 * @returns {{points: {time:number, hz:number}[], correctedSyllables: number[],
 *   adjustments: ({meanAbsSt:number, maxAbsSt:number}|null)[]}|null}
 *   null when there is nothing to correct — every scored syllable was already
 *   good, or none could be corrected — in which case the caller should not
 *   offer the playback rather than offering audio identical to the original.
 */
export function buildCorrectedPitchPoints (analysis, res, matches, normalizer) {
  if (!analysis || !analysis.pitch || !res || !res.voiced) return null;
  if (!Array.isArray(res.spans) || !Array.isArray(res.syllables)) return null;

  const { n: N, dx, x1: t0, values: hz } = analysis.pitch;
  if (!(N > 0) || !(dx > 0) || !hz || hz.length < N) return null;

  const spans = res.spans;
  const correctable = spans.map((_span, i) => {
    const f = res.syllables[i];
    const m = matches && matches[i];
    return !!(f && f.voiced && m && (m.verdict !== 'good' || asBad(m)) && Number.isFinite(m.shift) &&
      m.ref && Array.isArray(m.ref.coefs) && m.ref.coefs.length >= 4);
  });
  if (!correctable.some(Boolean)) return null;

  // Frame → syllable index (-1 outside every span). Spans are contiguous and
  // inclusive (segmentation.js), so this is a partition of the voiced span.
  const owner = new Int32Array(N).fill(-1);
  spans.forEach((s, i) => {
    const a = Math.max(0, s.start);
    const b = Math.min(N - 1, s.end);
    for (let k = a; k <= b; k++) owner[k] = i;
  });

  /*
   * The correction is computed over each syllable's VOWEL CORE — the window
   * the Legendre fit (and so the score) was taken over — not across its full
   * span, and outside the core it holds at the endpoint value.
   *
   * `coefs` are normalized time across the CORE, so a T4 whose band says
   * "fall five semitones" means five semitones across the core. Stretch the
   * same curve over the whole span (typically ~1.8x longer, because the core
   * excludes the quieter consonantal shoulders) and the core only sees the
   * middle of it: re-measured, the fall comes back at barely half what was
   * asked for — a correction the app itself would fail. Holding the endpoint
   * outside the core is both the safe choice (a cubic continued past its
   * domain diverges fast) and the natural-sounding one; the smoothing pass
   * below rounds the joins.
   */
  const coreFrames = spans.map((span, i) => {
    if (!correctable[i]) return null;
    const f = res.syllables[i];
    const toFrame = t => (t - t0) / dx;
    const a = Number.isFinite(f.coreStartTime) ? toFrame(f.coreStartTime) : span.start;
    const b = Number.isFinite(f.coreEndTime) ? toFrame(f.coreEndTime) : span.end;
    return (b > a) ? { start: a, end: b } : { start: span.start, end: span.end };
  });

  const coreT = (syl, frame) => {
    const c = coreFrames[syl];
    const width = c.end - c.start;
    let u = width > 0 ? (frame - c.start) / width : 0.5;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    return 2 * u - 1;
  };

  /* The learner's fitted contour at `tn`, and how far it must move (ST) to sit
   * inside the band: the drawn line is fit + shift; clip its residual from the
   * reference to ±marginFor(match)·radius and the difference is the change. */
  const fitAt = (syl, tn) => legendreAt(res.syllables[syl].coefs, tn);
  const clipDelta = (syl, tn) => {
    const m = matches[syl];
    const e = fitAt(syl, tn) + m.shift - legendreAt(m.ref.coefs, tn);
    const r = marginFor(m) * m.ref.tolerance.good;
    return Math.max(-r, Math.min(r, e)) - e;
  };
  /*
   * Where the height was already inside the band, the fix must not move it:
   * clipping is asymmetric (a T4 that falls too far is clipped mostly at its
   * tail), so its raw mean is a height change nobody asked for — measured at
   * 1.6 ST on a real recording. Removing that mean keeps the learner's level
   * and still lands inside the band: the residual becomes clip(e) − mean + the
   * original height offset, so rms² ≤ r² + heightOffset² ≤ 2r², i.e. ≤ 0.99 of
   * the good radius at CONFIG.correctionMargin 0.7 (and just |heightOffset| for a
   * bad syllable, whose clip is to the centre line). A real height miss keeps
   * the plain clip, so it IS corrected as height.
   */
  const meanDelta = spans.map((_s, i) => {
    if (!correctable[i]) return 0;
    const m = matches[i];
    if (Math.abs(m.heightOffset) > CONFIG.correctionMargin * m.ref.tolerance.good) return 0;
    let sum = 0;
    for (let j = 0; j < MEAN_SAMPLES; j++) sum += clipDelta(i, -1 + 2 * j / (MEAN_SAMPLES - 1));
    return sum / MEAN_SAMPLES;
  });
  const deltaAt = (syl, tn) => clipDelta(syl, tn) - meanDelta[syl];

  // Too little periodic content to retime (see CONFIG.minVoicedFraction).
  correctable.forEach((c, i) => {
    if (!c) return;
    const core = coreFrames[i];
    const a = Math.max(0, Math.ceil(core.start));
    const b = Math.min(N - 1, Math.floor(core.end));
    let total = 0;
    let voiced = 0;
    for (let k = a; k <= b; k++) {
      total++;
      if (Number.isFinite(hz[k]) && hz[k] > 0) voiced++;
    }
    if (total > 0 && voiced / total < CONFIG.minVoicedFraction) correctable[i] = false;
  });

  if (!correctable.some(Boolean)) return null;

  // Where the syllable's fitted contour sits in log2 Hz: the reference the
  // features were normalized against when it was scored (the normalizer has
  // not been updated since — callers build this before committing).
  const refLog = res.syllables.map((f, i) => {
    if (!correctable[i]) return null;
    const r = normalizer && normalizer.referenceLogF0(f.medianHz);
    return Number.isFinite(r) ? r : null;
  });
  refLog.forEach((r, i) => { if (correctable[i] && r == null) correctable[i] = false; });
  if (!correctable.some(Boolean)) return null;

  const rawLog = new Array(N);
  for (let k = 0; k < N; k++) {
    const f = hz[k];
    rawLog[k] = (Number.isFinite(f) && f > 0) ? Math.log2(f) : NaN;
  }
  const localMean = movingAverage(rawLog, Math.max(3, Math.round(CONFIG.residualSmoothSec / dx) | 1));

  // --- Desired contour, frame by frame, in log2 Hz ----------------------
  // Inside a corrected syllable: the corrected drawn line (the learner's own
  // fit, moved by deltaAt) plus the recording's clamped micro-detail.
  // Unvoiced frames get the line alone, which keeps the tier continuous across
  // a mid-syllable consonant instead of leaving Praat to interpolate a hole.
  const desiredLog = new Array(N);
  const sumAbs = new Array(spans.length).fill(0);
  const maxAbs = new Array(spans.length).fill(0);
  const count = new Array(spans.length).fill(0);
  for (let k = 0; k < N; k++) {
    const i = owner[k];
    if (i < 0 || !correctable[i]) {
      desiredLog[k] = rawLog[k];
      continue;
    }
    const tn = coreT(i, k);
    const d = deltaAt(i, tn);
    sumAbs[i] += Math.abs(d); count[i]++;
    if (Math.abs(d) > maxAbs[i]) maxAbs[i] = Math.abs(d);

    const line = refLog[i] + (fitAt(i, tn) + d) / 12;
    // A bad syllable's track is where the creak and octave junk live, and its
    // line is the reference's, not the learner's — there is no micro-prosody
    // of theirs riding on it to keep.
    const maxSt = CONFIG.residualMaxSt;
    const detail = (!asBad(matches[i]) &&
        Number.isFinite(rawLog[k]) && Number.isFinite(localMean[k]))
      ? Math.max(-maxSt, Math.min(maxSt, 12 * (rawLog[k] - localMean[k]))) / 12
      : 0;
    desiredLog[k] = line + detail;
  }

  // Smooth in the log domain (semitones are log pitch; smoothing raw Hz
  // would bias every transition downward). movingAverage already ignores
  // NaN neighbours, so unvoiced gaps don't drag the ends of a run.
  const window = Math.max(3, Math.round(CONFIG.correctionSmoothSec / dx) | 1);
  const smoothed = movingAverage(desiredLog, window);

  const tMax = analysis.duration > 0 ? analysis.duration : t0 + (N - 1) * dx;
  const points = [];
  for (let k = 0; k < N; k++) {
    const v = smoothed[k];
    if (!Number.isFinite(v)) continue;
    const time = t0 + k * dx;
    if (time < 0 || time > tMax) continue;
    // Clamp to the tracker's own range: a point outside it describes a pitch
    // this pipeline could not have measured and cannot meaningfully re-impose.
    const fq = Math.min(CONFIG.pitchCeilingHz, Math.max(CONFIG.pitchFloorHz, Math.pow(2, v)));
    points.push({ time, hz: fq });
  }
  // Praat needs two points to define a contour; one is a constant pitch, and
  // a "corrected" recording on a monotone is worse than no feature at all.
  if (points.length < 2) return null;

  return {
    points,
    correctedSyllables: correctable.reduce((acc, c, i) => (c ? acc.concat(i) : acc), []),
    // How much each corrected syllable was moved, semitones — small numbers
    // are the point. null where nothing was corrected.
    adjustments: correctable.map((c, i) => (c && count[i]
      ? { meanAbsSt: sumAbs[i] / count[i], maxAbsSt: maxAbs[i] }
      : null))
  };
}

/**
 * True when there is nothing to correct because every scored syllable was
 * already good — so a caller can say so instead of silently hiding the button.
 * Never true under CONFIG.correctionTarget 'centre', which corrects good
 * syllables too.
 */
export function allScoredGood (matches) {
  if (CONFIG.correctionTarget === 'centre') return false;
  const scored = (matches || []).filter(Boolean);
  return scored.length > 0 && scored.every(m => m.verdict === 'good');
}

/**
 * Single-syllable convenience wrapper: same rules, one span. Lets the
 * single-word app share this logic verbatim with the phrase trainer rather
 * than keeping a second, drifting copy of it.
 *
 * @param {object} analysis    Praat analysis struct
 * @param {object} features    extractFeatures()'s return value (carries `span`)
 * @param {object|null} match  matchSyllable() result the attempt was scored with
 * @param {SpeakerNormalizer} normalizer
 */
export function buildCorrectedPitchPointsForSyllable (analysis, features, match, normalizer) {
  if (!features || !features.voiced || !features.span) return null;
  return buildCorrectedPitchPoints(
    analysis,
    { voiced: true, syllables: [features], spans: [features.span] },
    [match],
    normalizer
  );
}
