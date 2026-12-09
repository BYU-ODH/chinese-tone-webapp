/*
 * feedback.js — say WHY a production missed, in terms of what the canvas shows.
 *
 * The verdict comes from tone-match.js's band geometry. The coaching sentence
 * used to come from classifier.js's diagnose(), which is a different model
 * looking at different numbers, and native-speaker testing caught the seam
 * immediately: a level 中 drawn slightly ABOVE the T1 band was marked "Almost"
 * and told to "hold the pitch steady up high" — diagnose()'s T1 fallback, reached
 * precisely because the classifier found nothing wrong with the shape. The
 * learner was told to fix the one thing they had already done right.
 *
 * So the sentence is now derived from the SAME match that set the verdict and
 * drew the line, and it names one of three different problems:
 *
 *   'tone'   — the line sits inside ANOTHER tone's band. A real tone error.
 *   'height' — the shape would pass on its own; the line is just offset from
 *              the band. The right tone, pitched a little high or low.
 *   'shape'  — the contour itself differs, and the sentence names the part
 *              (slope / curvature) that differs most.
 *
 * The height/shape split is tone-match.js's heightOffset/shapeRms, which are
 * orthogonal (rms² = heightOffset² + shapeRms²), so the category is a property
 * of the drawn line rather than a second opinion about it.
 */

import { buildReferences, matchSyllable } from './tone-match.js';
import { CONFIG } from './config.js';

/* Mean-square of Legendre P_k over [-1, 1] is 1 / (2k + 1): the weight that
 * turns a coefficient difference into its share of the drawn deviation. */
const LEGENDRE_POWER = [1, 1 / 3, 1 / 5, 1 / 7];

const TONE_CUE = {
  1: 'Tone 1 stays high and level.',
  2: 'Tone 2 rises from low to high.',
  3: 'Tone 3 dips low.',
  4: 'Tone 4 starts high and falls sharply.'
};

/**
 * Explain a match in words.
 *
 * @param {object} features  extractSyllableFeatures() struct the match came from
 * @param {object|null} match  matchSyllable() result for the target tone
 * @param {object} opts
 * @param {number} opts.targetTone  the tone being aimed at (surface tone)
 * @param {number[]} [opts.acceptedTones]  every tone accepted at this position;
 *   none of them can be "heard instead". Defaults to [targetTone].
 * @param {number} [opts.shift]  the shift the match was made at, when it was
 *   imposed (a phrase's shared shift). Other tones are then compared at the same
 *   register rather than each sliding to its own best fit.
 * @param {object} [opts.classified]  classify() result. Geometry is weakest at
 *   T3 identity (EVALUATION_PLAN.md §0.6), so a 'tone' call involving T3 is only
 *   made when the rule classifier hears the same tone.
 * @returns {{kind:null|'tone'|'height'|'shape', heardTone:number|null,
 *   heightOffset:number, shapeRms:number, message:string|null}}
 */
export function explainMatch (features, match, opts = {}) {
  const target = opts.targetTone;
  const empty = { kind: null, heardTone: null, heightOffset: 0, shapeRms: 0, message: null };
  if (!match || !features || !features.voiced) return empty;

  const base = { heardTone: null, heightOffset: match.heightOffset, shapeRms: match.shapeRms };
  if (match.verdict === 'good') return { ...base, kind: null, message: null };

  const heard = heardInstead(features, match, target, opts);
  if (heard) {
    return {
      ...base,
      kind: 'tone',
      heardTone: heard,
      message: `That sounded like tone ${heard}. ${TONE_CUE[target] || ''}`.trim()
    };
  }

  // Would the shape pass if the height were right? Then height is the miss.
  // (CONFIG.heightMissShapeFactor scales that bar; 1 = exactly the good band.)
  if (match.shapeRms <= match.ref.tolerance.good * CONFIG.heightMissShapeFactor) {
    return { ...base, kind: 'height', message: heightMessage(match.heightOffset) };
  }
  return { ...base, kind: 'shape', message: shapeMessage(target, features.coefs, match.ref) };
}

/**
 * The tone this line is actually inside the band of, if it is not an accepted
 * one — or null. Requires the other tone to be a genuine 'good' match AND closer
 * than the target: brushing another band while still nearest your own is not a
 * tone error.
 */
function heardInstead (features, match, target, opts) {
  const accepted = new Set(opts.acceptedTones || [target]);
  const matchOpts = Number.isFinite(opts.shift) ? { shift: opts.shift } : {};
  let best = null;
  for (const t of [1, 2, 3, 4]) {
    if (accepted.has(t)) continue;
    const m = matchSyllable(features, buildReferences(t), matchOpts);
    if (m && m.verdict === 'good' && m.rms < match.rms && (!best || m.rms < best.rms)) {
      best = { tone: t, rms: m.rms };
    }
  }
  if (!best) return null;
  if ((best.tone === 3 || target === 3) && opts.classified &&
      opts.classified.bestTone !== best.tone) {
    return null;
  }
  return best.tone;
}

function heightMessage (offset) {
  return offset > 0
    ? 'Right shape — your line is a little above the band. Try it slightly lower in your voice.'
    : 'Right shape — your line is a little below the band. Try it slightly higher in your voice.';
}

/**
 * Name the part of the contour that differs most from the matched reference.
 * The comparison is against the reference the learner was scored on — for T3
 * that is whichever realization (full dip or half-third) they were nearest —
 * so the advice never pulls them toward a form they were not attempting.
 */
function shapeMessage (tone, coefs, ref) {
  let k = 1;
  let worst = -1;
  for (let j = 1; j <= 3; j++) {
    const p = ((coefs[j] || 0) - ref.coefs[j]) ** 2 * LEGENDRE_POWER[j];
    if (p > worst) { worst = p; k = j; }
  }
  const d = (coefs[k] || 0) - ref.coefs[k];

  if (tone === 1) {
    if (k === 1) return d > 0
      ? 'Your line drifts upward — keep tone 1 level.'
      : 'Your line slides downward — keep tone 1 level.';
    return 'Your line bends — hold tone 1 steady from start to finish.';
  }
  if (tone === 2) {
    if (k === 1) return d < 0
      ? 'Make the rise bigger — start lower and finish higher.'
      : 'The rise is steeper than it needs to be — ease into it.';
    if (k === 2) return d < 0
      ? 'Let the rise build toward the end rather than climbing straight away.'
      : 'Start rising a little sooner — one smooth climb.';
    return 'Make it one smooth rise from low to high.';
  }
  if (tone === 3) {
    const halfThird = ref.coefs[2] < 0;
    if (halfThird) {
      return k === 1 && d < 0
        ? 'Settle low without dropping quite so far.'
        : 'Let the pitch sink low and stay low.';
    }
    if (k === 2) return d < 0
      ? 'Dip lower in the middle, then come back up.'
      : 'Soften the dip — it doesn\'t need to swing so far.';
    if (k === 1) return d > 0
      ? 'Your line ends high — come back up only a little after the dip.'
      : 'Come back up a little at the end of the dip.';
    return 'A clearer dip low in the middle.';
  }
  if (tone === 4) {
    if (k === 1) return d > 0
      ? 'Make the fall bigger — start high and drop fast.'
      : 'Start high and fall — not quite so steeply.';
    return 'Fall in one smooth drop from high to low.';
  }
  return 'Try again, watching the target shape.';
}
