/*
 * config.js — every tunable that shapes the evaluation, the feedback or the
 * display, in one schema, so researchers can change them from an Options
 * dialog instead of editing source (issue #11).
 *
 * WHY A SCHEMA AND NOT A SETTINGS OBJECT. The dialog, the validation, the
 * "Copy JSON" export and the attempt payload all need to know the same things
 * about each value — its default, its range, what it means, and what has to be
 * re-run when it changes. PARAMS is the one place that is written down; the
 * engine modules only ever read CONFIG.someKey.
 *
 * READ AT CALL TIME. Engine code reads CONFIG.x inside the function that uses
 * it, never into a module constant at import, so a change applies to the very
 * next call. Explicit options a caller passes (matchSyllable's opts.maxShift,
 * segmentSyllables' opts) still win over CONFIG: scripts that sweep a value
 * keep working unchanged.
 *
 * DEFAULTS ARE THE SHIPPED BEHAVIOUR, exactly. The reasoning for each value
 * stays next to the code that uses it (tone-match.js's slack table,
 * features.js's vowel-core notes, ...); `help` here is the one-line version.
 * test_config.mjs pins every default to the value the engine used before this
 * module existed.
 *
 * `applies` says what a change needs, so a host can re-score the last attempt
 * live:
 *   'rescore'   re-run everything from the kept Praat analysis: features,
 *               segmentation, matching, feedback, drawing, correction points.
 *   'reanalyze' re-run denoising and Praat on the kept original audio first.
 *   'record'    only affects the next recording (capture, or what the running
 *               speaker reference learns from an attempt).
 *
 * `when: { key, value }` marks a parameter that only matters while that select
 * has that value; the dialog hides it otherwise. It does not stop the value
 * being set or exported.
 *
 * Pure: no DOM, no storage. Persistence belongs to the host.
 */

/** Order of the dialog's sections, pipeline order. */
export const GROUPS = [
  'Capture',
  'Denoise',
  'Pitch tracking (Praat)',
  'Speech span & segmentation',
  'Vowel core',
  'Features & smoothing',
  'Calibration & normalization',
  'Matching & scoring',
  'Feedback',
  'Display',
  'Pitch correction'
];

/**
 * One sentence per section, shown under its heading even while it is
 * collapsed: what the section contributes to the outcome, and where a value is
 * known to matter, which one. Measured figures are from
 * scripts/evaluate-native-acceptance.mjs (native two-syllable words).
 */
export const GROUP_NOTES = {
  'Capture':
    'Decides how much of the take reaches the analyser; a longer post-roll keeps a final syllable that was cut off.',
  'Denoise':
    'Cleans the copy that gets analysed, which matters a lot on noisy recordings (+13pp) and not at all on quiet ones.',
  'Pitch tracking (Praat)':
    'Turns audio into a pitch track, so its errors (octave jumps, missing creaky T3 frames) reach every later step; the floor and voicing threshold matter most.',
  'Speech span & segmentation':
    'Decides where each syllable starts and ends, which sets what pitch every syllable is judged on.',
  'Vowel core':
    'Decides how much of each syllable is scored; a larger intensity drop (20–25 dB) keeps more of its edges.',
  'Features & smoothing':
    'Decides how smooth the scored line is; a curvature penalty of 10–20 passes about 5pp more native words but also accepts more wrong tones.',
  'Calibration & normalization':
    'Decides whether pitch height is judged relative to the learner\'s own voice or ignored in favour of shape alone.',
  'Matching & scoring':
    'Sets how strict pass/fail is, and is the biggest lever on it: per-syllable slack up to 1 ST and band width forgive natives most, at the cost of accepting more wrong tones.',
  'Feedback':
    'Changes only the wording of tips, not the verdicts.',
  'Display':
    'Changes only what is drawn, not what is scored.',
  'Pitch correction':
    'Shapes only the corrected-voice playback; seam smoothing and the correction target change how natural it sounds.'
};

const num = (key, group, label, def, min, max, step, applies, help, extra = {}) =>
  ({ key, group, label, help, type: 'number', default: def, min, max, step, applies, ...extra });
const bool = (key, group, label, def, applies, help, extra = {}) =>
  ({ key, group, label, help, type: 'boolean', default: def, applies, ...extra });
const select = (key, group, label, def, choices, applies, help) =>
  ({ key, group, label, help, type: 'select', default: def, choices, applies });

const [CAP, DEN, PRA, SEG, VOW, FEA, CAL, MAT, FEED, DIS, COR] = GROUPS;

const GUIDED = { key: 'segmenter', value: 'guided' };
const PEAKS = { key: 'segmenter', value: 'peaks' };
const BY_CLASSIFIER = { key: 'verdictModel', value: 'classifier' };
const MINIMAL_FIX = { key: 'correctionTarget', value: 'minimal' };

export const PARAMS = [
  /* ---- Capture ---------------------------------------------------- */
  bool('micDsp', CAP, 'Browser mic processing', false, 'record',
    'Turn on the browser\'s echo cancellation, noise suppression and auto-gain; off by default because they can distort pitch. Takes effect when the microphone is reopened.'),
  num('postRollSec', CAP, 'Keep recording after release', 0.05, 0, 0.5, 0.01, 'record',
    'Audio kept after the button is let go, so an early release does not cut off the last syllable.', { unit: 's' }),
  num('headTrimSec', CAP, 'Trim from start', 0.08, 0, 0.3, 0.01, 'record',
    'Cut from the start of each take to remove the click of pressing the button.', { unit: 's' }),
  num('endFadeSec', CAP, 'End fade', 0.01, 0, 0.1, 0.005, 'record',
    'Fade at the very end so the cut does not click on playback.', { unit: 's' }),
  num('minUsableSec', CAP, 'Shortest usable capture', 0.1, 0, 1, 0.01, 'record',
    'Captures shorter than this (after trimming) are discarded by the recorder.', { unit: 's' }),
  num('minDurationSec', CAP, 'Shortest take scored', 0.15, 0, 1, 0.01, 'record',
    'Takes shorter than this get "hold the button while you speak" instead of a score.', { unit: 's' }),

  /* ---- Denoise ---------------------------------------------------- */
  bool('denoise', DEN, 'RNNoise denoising', true, 'reanalyze',
    'Denoise the copy that gets analysed (playback is always the original); measured +13pp on noisy recordings, neutral on quiet ones.'),

  /* ---- Pitch tracking (Praat) -------------------------------------- */
  num('pitchFloorHz', PRA, 'Pitch floor', 75, 30, 300, 5, 'reanalyze',
    'Lowest pitch Praat looks for; low enough for creaky T3 dips. Also bounds corrected playback.', { unit: 'Hz' }),
  num('pitchCeilingHz', PRA, 'Pitch ceiling', 600, 200, 1200, 10, 'reanalyze',
    'Highest pitch Praat looks for; high enough for excited T1/T4 onsets in child voices.', { unit: 'Hz' }),
  num('analysisTimeStep', PRA, 'Frame step', 0.005, 0.001, 0.02, 0.001, 'reanalyze',
    'Time between pitch, intensity and harmonicity frames.', { unit: 's' }),
  num('pitchMaxCandidates', PRA, 'Max candidates', 15, 2, 30, 1, 'reanalyze',
    'Pitch candidates Praat considers per frame.'),
  bool('pitchVeryAccurate', PRA, 'Very accurate', false, 'reanalyze',
    'Praat\'s "very accurate" autocorrelation window (slower).'),
  num('pitchSilenceThreshold', PRA, 'Silence threshold', 0.01, 0, 0.2, 0.005, 'reanalyze',
    'Frames quieter than this (relative to the peak) are unvoiced; lower than Praat\'s 0.03 so quiet creaky stretches survive.'),
  num('pitchVoicingThreshold', PRA, 'Voicing threshold', 0.3, 0, 1, 0.05, 'reanalyze',
    'How periodic a frame must be to get a pitch; lower than Praat\'s 0.45 so creaky T3 frames are not dropped.'),
  num('pitchOctaveCost', PRA, 'Octave cost', 0.01, 0, 0.2, 0.01, 'reanalyze',
    'Preference for higher pitch candidates (guards against octave-low errors).'),
  num('pitchOctaveJumpCost', PRA, 'Octave-jump cost', 0.35, 0, 2, 0.05, 'reanalyze',
    'Penalty for frame-to-frame octave jumps.'),
  num('pitchVoicedUnvoicedCost', PRA, 'Voiced/unvoiced cost', 0.14, 0, 1, 0.01, 'reanalyze',
    'Penalty for switching between voiced and unvoiced.'),
  num('hnrSilenceThreshold', PRA, 'HNR silence threshold', 0.1, 0, 1, 0.01, 'reanalyze',
    'Silence threshold of the harmonicity (HNR) pass, which separates vowels from consonants and noise.'),
  num('hnrPeriodsPerWindow', PRA, 'HNR periods per window', 1, 0.5, 6, 0.5, 'reanalyze',
    'Analysis window of the harmonicity pass, in pitch periods.'),

  /* ---- Speech span & segmentation ---------------------------------- */
  num('maxBridgeGapSec', SEG, 'Bridge pitch dropouts up to', 0.1, 0, 0.3, 0.01, 'rescore',
    'Unvoiced gaps shorter than this are filled in, so a creaky T3 dip does not break the contour.', { unit: 's' }),
  num('speechSpanDropDb', SEG, 'Edge silence drop', 25, 5, 60, 1, 'rescore',
    'Single words: frames this far below the loudest frame are trimmed from the ends as silence or noise.', { unit: 'dB' }),
  num('speechEdgeHnrFloor', SEG, 'Edge noise HNR floor', 8, 0, 30, 1, 'rescore',
    'Single words: quiet edge frames with HNR below this are trimmed as breath or noise.', { unit: 'dB' }),
  num('speechEdgeQuietDb', SEG, 'Edge noise quietness', 15, 0, 60, 1, 'rescore',
    '...but only when also this far below the peak, so loud voiced consonants are kept.', { unit: 'dB' }),
  select('segmenter', SEG, 'Phrase segmenter', 'guided', [
    { value: 'guided', label: 'Guided by target tones', help: 'Picks the boundaries that best fit the expected tones (+13pp over even split).' },
    { value: 'peaks', label: 'Blind intensity peaks', help: 'Loudness peaks only, no knowledge of the tones (measured: no better than even split).' },
    { value: 'even', label: 'Even split', help: 'Equal-length syllables; the baseline the others are measured against.' }
  ], 'rescore', 'How a phrase is cut into syllables.'),
  num('guidedSmoothSec', SEG, 'Intensity smoothing', 0.03, 0.005, 0.2, 0.005, 'rescore',
    'Smoothing before looking for the intensity dips that are candidate boundaries.', { unit: 's', when: GUIDED }),
  num('guidedGateFailScore', SEG, 'Unscoreable-span score', -1, -5, 0, 0.1, 'rescore',
    'Score a candidate syllable too short or quiet to analyse gets; below every real score so the search avoids such cuts.', { when: GUIDED }),
  num('peaksSmoothSec', SEG, 'Intensity smoothing', 0.03, 0.005, 0.2, 0.005, 'rescore',
    'Smoothing before looking for intensity peaks.', { unit: 's', when: PEAKS }),
  num('peaksVoicingToleranceFrames', SEG, 'Voicing tolerance', 2, 0, 10, 1, 'rescore',
    'A peak counts as voiced if any frame this close has a pitch.', { unit: 'frames', when: PEAKS }),
  num('peaksMinProminenceDb', SEG, 'Min peak prominence', 6, 0, 30, 0.5, 'rescore',
    'How far a peak must stand above its neighbouring dips to count as a syllable.', { unit: 'dB', when: PEAKS }),

  /* ---- Vowel core --------------------------------------------------- */
  num('vowelCoreDropDb', VOW, 'Vowel intensity drop', 15, 3, 40, 1, 'rescore',
    'The scored vowel extends from its loudest frame until intensity falls this far; larger keeps more of the syllable ("truncating syllables too much").', { unit: 'dB' }),
  num('vowelCoreHnrDrop', VOW, 'Consonant HNR drop', 8, 0, 30, 1, 'rescore',
    'Edge frames this far below the vowel\'s median HNR are trimmed as voiced consonants (n, l, r...).', { unit: 'dB' }),
  num('vowelCoreErodeCap', VOW, 'Max consonant trim', 0.4, 0, 0.9, 0.05, 'rescore',
    'Most of the vowel span the consonant trim may remove (fraction); 0 disables it.'),
  num('minCoreFrames', VOW, 'Min vowel frames', 6, 4, 40, 1, 'rescore',
    'The vowel core is widened to at least this many frames so the curve fit stays stable.', { unit: 'frames' }),

  /* ---- Features & smoothing ------------------------------------------ */
  num('minVoicedFrames', FEA, 'Min voiced frames', 8, 1, 60, 1, 'rescore',
    'A syllable with fewer pitched frames is "couldn\'t hear that" rather than scored.', { unit: 'frames' }),
  num('minVoicedDurationSec', FEA, 'Min voiced duration', 0.1, 0, 0.5, 0.01, 'rescore',
    'A syllable whose pitched stretch is shorter than this is not scored.', { unit: 's' }),
  num('minHnrForScoring', FEA, 'Min clip HNR', 3, -10, 20, 0.5, 'rescore',
    'A recording whose average HNR is below this is treated as noise and not scored.', { unit: 'dB' }),
  num('preFitSmoothFrames', FEA, 'Pre-fit smoothing', 3, 1, 15, 2, 'rescore',
    'Moving-average window applied to the pitch before the curve fit; 1 = none.', { unit: 'frames' }),
  select('fitOrder', FEA, 'Curve fit', 'cubic', [
    { value: 'cubic', label: 'Cubic', help: 'Level, slope, bend and S-bend (shipped).' },
    { value: 'quadratic', label: 'Quadratic', help: 'Level, slope and one bend; cannot wave at both ends ("use quadratic smoothing?"). Tolerances were measured on cubic fits.' }
  ], 'rescore', 'Order of the Legendre curve fitted to each syllable\'s pitch.'),
  num('curvaturePenalty', FEA, 'Curvature penalty', 0, 0, 50, 1, 'rescore',
    'Shrinks the fit\'s bends, most on short vowels, so jitter is not drawn as a wave; >0 is experimental (more false accepts).'),
  num('onsetOffsetFraction', FEA, 'Onset/offset window', 0.15, 0.05, 0.5, 0.05, 'rescore',
    'Fraction of the vowel averaged for its start and end height (used by the rule classifier\'s T3 cue).'),
  num('registerOutlierSt', FEA, 'Implausible level', 12, 3, 24, 1, 'rescore',
    'A syllable whose average level is further than this from the speaker\'s register is scored shape-only (likely an octave error).', { unit: 'ST' }),

  /* ---- Calibration & normalization ------------------------------------ */
  select('registerRegime', CAL, 'Register', 'auto', [
    { value: 'auto', label: 'Auto', help: 'Judge height once the speaker reference is trusted (after calibration).' },
    { value: 'shapeOnly', label: 'Shape only', help: 'Never trust the register: height is ignored, only shape is judged ("adjust for vocal range").' }
  ], 'rescore', 'Whether a syllable\'s height relative to the speaker\'s voice is judged.'),
  num('trustMinUtterances', CAL, 'Trust after utterances', 4, 1, 20, 1, 'rescore',
    'Takes needed before the speaker reference is trusted.'),
  num('trustMinTones', CAL, 'Trust after distinct tones', 2, 1, 4, 1, 'rescore',
    'Distinct tones practised before the speaker reference is trusted.'),
  num('trustMinRangeSt', CAL, 'Pitch range needed', 6, 0, 15, 0.5, 'rescore',
    'Spread of pitch (10th-90th percentile) needed before the reference is trusted, without calibration.', { unit: 'ST' }),
  num('calibratedMinRangeSt', CAL, 'Pitch range after calibration', 3, 0, 15, 0.5, 'rescore',
    'The same bar once a calibration pass has been completed (placeholder, not yet validated).', { unit: 'ST' }),
  num('maxFramesPerUtterance', CAL, 'Frames learned per take', 30, 1, 200, 1, 'record',
    'Most frames one take adds to the speaker reference, so one long take cannot dominate it.', { unit: 'frames' }),
  num('decayAtCount', CAL, 'Reference memory', 600, 50, 5000, 50, 'record',
    'When this many frames have accumulated, old ones are halved, so the reference can follow a drifting voice.', { unit: 'frames' }),
  num('refFrameEdgeFraction', CAL, 'Skip syllable edges', 0.15, 0, 0.45, 0.05, 'record',
    'Fraction trimmed from each end of a syllable before it teaches the speaker reference (transitions are not steady pitch).'),
  num('refFrameDbWindow', CAL, 'Loudness window', 10, 1, 40, 1, 'record',
    'Only frames within this of the loudest teach the speaker reference.', { unit: 'dB' }),
  num('refFrameOutlierSt', CAL, 'Outlier cut', 9, 1, 24, 1, 'record',
    'Frames further than this from the syllable median are dropped (octave errors).', { unit: 'ST' }),

  /* ---- Matching & scoring --------------------------------------------- */
  select('verdictModel', MAT, 'Verdict from', 'geometry', [
    { value: 'geometry', label: 'Band geometry', help: 'Good/close/bad from distance to the drawn band, so a line inside the band is always good.' },
    { value: 'classifier', label: 'Rule classifier', help: 'Good/close/bad from the hand-tuned rule classifier\'s score; the band is drawn but no longer decides.' }
  ], 'rescore', 'Which model marks each syllable good, close or bad ("line in band is judged incorrect").'),
  num('classifierGoodScore', MAT, 'Good at score', 0.72, 0, 1, 0.01, 'rescore',
    'Classifier score (0-1) at or above which a syllable is good, if it is also the best-scoring tone.', { when: BY_CLASSIFIER }),
  num('classifierCloseScore', MAT, 'Close at score', 0.5, 0, 1, 0.01, 'rescore',
    'Classifier score at or above which a syllable is close.', { when: BY_CLASSIFIER }),
  select('scoredContour', MAT, 'Scored line', 'fit', [
    { value: 'fit', label: 'Curve fit', help: 'The smooth fitted curve (what the tolerances were measured on).' },
    { value: 'raw', label: 'Raw pitch', help: 'The measured pitch over the vowel, unfitted; reads as worse until tolerances are re-derived.' }
  ], 'rescore', 'Whether the fitted curve or the measured pitch itself is compared with the band.'),
  num('toleranceScale', MAT, 'Band width ×', 1, 0.25, 3, 0.05, 'rescore',
    'Scales every tone\'s good and close radius ("more forgiving with exact pitch"); the drawn band scales with it.'),
  num('maxShiftSt', MAT, 'Register slack', 2, 0, 6, 0.25, 'rescore',
    'How far a whole take may be moved up or down to fit the band, once the register is trusted.', { unit: 'ST' }),
  num('syllableSlackSt', MAT, 'Per-syllable slack', 1, 0, 4, 0.25, 'rescore',
    'Extra up/down allowance per syllable within a phrase, for natural height differences between syllables.', { unit: 'ST' }),
  num('durationOkMin', MAT, 'Duration OK from', 0.6, 0, 2, 0.05, 'rescore',
    'Shortest length, relative to the reference, reported as a normal duration (reported only, never scored).', { unit: '×' }),
  num('durationOkMax', MAT, 'Duration OK up to', 1.8, 0.5, 5, 0.05, 'rescore',
    'Longest length, relative to the reference, reported as a normal duration.', { unit: '×' }),

  /* ---- Feedback --------------------------------------------------------- */
  num('heightMissShapeFactor', FEED, 'Height-miss shape bar', 1, 0, 3, 0.05, 'rescore',
    'A miss is called "right shape, wrong height" when the shape alone is within this × the good radius; otherwise a shape tip is given.'),

  /* ---- Display ---------------------------------------------------------- */
  select('displayContour', DIS, 'Learner line', 'fit', [
    { value: 'fit', label: 'Scored line', help: 'Exactly the line that was scored.' },
    { value: 'raw', label: 'Raw pitch', help: 'The measured pitch over the whole syllable, without fitting ("draw lines without curving at beginning and end"); not what was scored.' },
    { value: 'both', label: 'Both', help: 'The raw pitch drawn faintly under the scored line.' }
  ], 'rescore', 'Which learner contour the canvas draws.'),
  num('displayRangeSt', DIS, 'Vertical range ±', 10, 4, 24, 1, 'rescore',
    'Semitones above and below the speaker\'s centre shown on the canvas.', { unit: 'ST' }),
  num('contourLineWidth', DIS, 'Line width', 3, 1, 8, 0.5, 'rescore',
    'Width of the learner\'s line.', { unit: 'px' }),
  num('closeBandAlpha', DIS, 'Close band opacity', 0.45, 0, 1, 0.05, 'rescore',
    'Opacity of the outer (close) band.'),
  num('goodBandAlpha', DIS, 'Good band opacity', 1, 0, 1, 0.05, 'rescore',
    'Opacity of the inner (good) band.'),
  num('guideAlpha', DIS, 'Guide line opacity', 0.55, 0, 1, 0.05, 'rescore',
    'Opacity of the dashed reference line.'),

  /* ---- Pitch correction ----------------------------------------------------- */
  select('correctionTarget', COR, 'Correct toward', 'minimal', [
    { value: 'minimal', label: 'Smallest fix', help: 'Good syllables untouched; close ones pulled just inside the band; bad ones onto its centre line.' },
    { value: 'centre', label: 'Centre line', help: 'Every scored syllable, good ones included, moved onto the reference centre line ("T2+T3 corrected was too high on T3").' }
  ], 'rescore', 'What the corrected playback moves each syllable to.'),
  num('correctionMargin', COR, 'Close: land at', 0.7, 0, 1, 0.05, 'rescore',
    'Where a close syllable is moved to, as a fraction of the good radius (below 1 lands inside rather than on the edge).', { when: MINIMAL_FIX }),
  num('badCorrectionMargin', COR, 'Bad: land at', 0, 0, 1, 0.05, 'rescore',
    'The same for bad syllables; 0 = onto the centre line, since their shape is the mistake.', { when: MINIMAL_FIX }),
  num('residualSmoothSec', COR, 'Keep detail finer than', 0.05, 0.01, 0.3, 0.01, 'rescore',
    'Pitch detail faster than this is carried over from the recording onto a corrected close syllable, so it still sounds like the speaker.', { unit: 's', when: MINIMAL_FIX }),
  num('residualMaxSt', COR, 'Max kept detail', 1, 0, 4, 0.25, 'rescore',
    'Largest carried-over detail; bigger excursions are tracking errors, not prosody.', { unit: 'ST', when: MINIMAL_FIX }),
  num('correctionSmoothSec', COR, 'Seam smoothing', 0.025, 0.005, 0.2, 0.005, 'rescore',
    'Smoothing of the corrected contour, mainly at syllable seams so a tone change is not heard as a click ("T4 correction sounds like two tones").', { unit: 's' }),
  num('minVoicedFraction', COR, 'Min voiced to correct', 0.5, 0, 1, 0.05, 'rescore',
    'A syllable is only corrected if at least this fraction of it is voiced; below it resynthesis silently changes nothing.'),
  num('resynthTimeStep', COR, 'Resynthesis step', 0.01, 0.005, 0.05, 0.005, 'rescore',
    'Time step of Praat\'s pitch manipulation for the corrected playback.', { unit: 's' })
];

/** Defaults by key — what CONFIG starts as and resetConfig() returns to. */
export const DEFAULTS = Object.freeze(Object.fromEntries(PARAMS.map(p => [p.key, p.default])));

const BY_KEY = new Map(PARAMS.map(p => [p.key, p]));

/** Live values. Mutated only through setConfig()/resetConfig(). */
export const CONFIG = { ...DEFAULTS };

const listeners = new Set();

/** Is this descriptor relevant under these values (its `when` select is set to its value)? */
export function isActive (param, values = CONFIG) {
  return !param.when || values[param.when.key] === param.when.value;
}

/* Coerce one value to the descriptor's type, or undefined to reject it. */
function coerce (p, v) {
  if (p.type === 'boolean') {
    if (typeof v === 'boolean') return v;
    if (v === 'true' || v === 'false') return v === 'true';
    return undefined;
  }
  if (p.type === 'select') {
    return p.choices.some(c => c.value === v) ? v : undefined;
  }
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
  let out = Math.min(p.max, Math.max(p.min, x));
  // Integer-stepped values (frame counts, candidates) stay integers.
  if (Number.isInteger(p.step) && Number.isInteger(p.default)) out = Math.round(out);
  return out;
}

/**
 * Apply a partial update. Unknown keys and values of the wrong type are
 * ignored; numbers are clamped to [min, max]. Listeners are told which keys
 * actually changed. Returns that list.
 */
export function setConfig (patch) {
  const changed = [];
  for (const [key, v] of Object.entries(patch || {})) {
    const p = BY_KEY.get(key);
    if (!p) continue;
    const x = coerce(p, v);
    if (x === undefined || Object.is(x, CONFIG[key])) continue;
    CONFIG[key] = x;
    changed.push(key);
  }
  if (changed.length) for (const fn of listeners) fn(changed);
  return changed;
}

/** Back to the shipped defaults. */
export function resetConfig () {
  return setConfig(DEFAULTS);
}

/** Subscribe to changes: fn(changedKeys). Returns an unsubscribe function. */
export function onConfigChange (fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Only the values that differ from the defaults — for Copy JSON and the attempt payload. */
export function configDiff () {
  const out = {};
  for (const p of PARAMS) if (!Object.is(CONFIG[p.key], p.default)) out[p.key] = CONFIG[p.key];
  return out;
}

const RANK = { record: 0, rescore: 1, reanalyze: 2 };

/**
 * The most a host has to redo for these changed keys: 'reanalyze' > 'rescore'
 * > 'record', or null for none.
 */
export function requiredAction (keys) {
  let best = null;
  for (const k of keys || []) {
    const a = BY_KEY.get(k)?.applies;
    if (a && (best === null || RANK[a] > RANK[best])) best = a;
  }
  return best;
}
