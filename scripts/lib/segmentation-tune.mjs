/*
 * segmentation-tune.mjs — raw Praat analyses for a clean subset of real
 * double-syllable ToneAudio clips, so scripts/tune-segmentation.mjs can sweep
 * segmentSyllables()'s thresholds cheaply (pure JS, no Praat) against real
 * per-syllable tone accuracy instead of re-extracting audio for every
 * combination tried. The analyses come from the drop's shared analysis cache
 * (analysis-cache.mjs), which owns staleness.
 *
 * "Clean subset" = double-category tokens with exactly 2 tone digits in
 * the filename — both syllables citation-tone-clear, no neutral-tone
 * digit-omission ambiguity to resolve first — and correctly produced:
 * deliberate-error takes are excluded here, so `targetTones` is both what was
 * asked and what was said. Target tones are CITATION tones (sandhi not
 * applied) — a constant bias across every threshold combo, so it doesn't
 * affect the relative comparison this sweep is for, only the absolute
 * accuracy numbers.
 *
 * The deliberate-error takes themselves (filename "4X2", see
 * pinyin-segment.mjs) are served separately by loadErrorTakes().
 *
 * Records come back in manifest (sorted path) order whatever TONEAUDIO_JOBS
 * was — consumers that sample by stride (calibration) depend on that.
 */
import { analyzeClips } from './analysis-cache.mjs';
import { buildManifest, applyStride } from './toneaudio-eval.mjs';

export function eligibleDoubleItems (dir) {
  return applyStride(buildManifest(dir))
    .filter(m => m.cat === 'double' && !m.mispronounced && m.tones.length === 2);
}

/*
 * Every deliberate-error take whose filename gives one tone digit per syllable
 * (neutral written 0), any length: single words, doubles with a neutral
 * syllable, phrases.
 */
export function errorTakeItems (dir) {
  return applyStride(buildManifest(dir)).filter(m => m.mispronounced && m.digits.length === m.nSyl);
}

async function withAnalyses (dir, items, { jobs, useCache = true, log }) {
  const analyses = await analyzeClips(dir, items.map(m => m.path), { jobs, refresh: !useCache, log });
  return items.map(item => {
    const { analysis = null } = analyses.get(item.path);
    return { item, voiced: !!analysis, analysis };
  });
}

/** Correct double-syllable takes with their analyses: { token, speaker, condition, targetTones, voiced, analysis }. */
export async function loadOrExtract (dir, { jobs = 1, useCache = true, log = () => {} } = {}) {
  const items = eligibleDoubleItems(dir);
  log(`${items.length} eligible double-syllable clips (both syllables citation-tone-clear, correctly produced)`);
  return (await withAnalyses(dir, items, { jobs, useCache, log })).map(({ item, voiced, analysis }) => ({
    token: item.token, speaker: item.speaker, condition: item.condition,
    targetTones: item.tones, voiced, analysis
  }));
}

/**
 * Deliberate-error takes with their analyses. targetTones / saidTones are per
 * SYLLABLE here, 0 = neutral: what was asked, and what was said.
 */
export async function loadErrorTakes (dir, { jobs = 1, log = () => {} } = {}) {
  const all = applyStride(buildManifest(dir)).filter(m => m.mispronounced);
  const items = errorTakeItems(dir);
  log(`${all.length} deliberate-error takes; ${items.length} with one tone digit per syllable`);
  return (await withAnalyses(dir, items, { jobs, log })).map(({ item, voiced, analysis }) => ({
    token: item.token, speaker: item.speaker, condition: item.condition, cat: item.cat,
    targetTones: item.digits.map(d => d.asked), saidTones: item.digits.map(d => d.said),
    voiced, analysis
  }));
}
