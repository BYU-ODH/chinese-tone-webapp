/*
 * native-scoring.mjs — the per-utterance scoring and tallying shared by
 * evaluate-native-acceptance.mjs (ToneAudio) and evaluate-aishell3.mjs:
 * score a correct native production through the shipped phrase scorer, count
 * how much of it is marked right, and how often the same syllable would be
 * marked right had a DIFFERENT tone been asked for (simulated false accept).
 */
import { SpeakerNormalizer } from '../../docs/single-word/features.js';
import { extractUtteranceFeatures, scoreUtterance } from '../../docs/single-word/utterance.js';
import { resolveSandhi } from '../../docs/single-word/sandhi.js';

/* Reference-building budget for one speaker: kept under
 * SpeakerNormalizer's DECAY_AT_COUNT for the same reason corpus-eval.mjs is. */
export const REF_CLIPS = 100;
export const REF_FRAMES_PER_SYLLABLE = 3;

export const pct = x => (x == null ? '   —  ' : `${(100 * x).toFixed(1)}%`.padStart(6));

/** Sandhi-resolve a citation tone sequence the way phrases.js does. */
export function sandhi (tones) {
  const { surfaceTones, acceptedTones, flags } = resolveSandhi(tones.map(tone => ({ tone })));
  return flags.length ? null : { surfaceTones, acceptedTones };
}

/**
 * A calibrated reference for one speaker, from a stride across their own
 * clips. Each clip is segmented with a throwaway normalizer (segmentation only
 * reads it) and every voiced syllable contributes a few cleaned frames,
 * labelled with its surface tone for the trust gate's tone-diversity check.
 */
export function speakerReference (clips) {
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

export function emptyTally () {
  const t = {};
  for (const tone of [1, 2, 3, 4]) t[tone] = { n: 0, good: 0, close: 0, bad: 0, wrongN: 0, wrongGood: 0 };
  return { byTone: t, clips: 0, allGood: 0, problems: { height: 0, shape: 0, tone: 0 } };
}

export function scoreClip (tally, clip, res, opts) {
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

export function summarize (t) {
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
