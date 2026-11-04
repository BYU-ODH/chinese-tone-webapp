/*
 * toneaudio-eval.mjs — shared evaluation machinery for the ToneAudio
 * real-recording drops (dated folders of student/instructor recordings,
 * gitignored personal data). Mirrors corpus-eval.mjs's shape but for a
 * corpus with mixed single/double/phrase tokens instead of Tone Perfect's
 * uniform monosyllables — see pinyin-segment.mjs for the categorization.
 *
 * Every clip — single, double, or phrase — is run through the SAME
 * monosyllable pipeline (it isolates one vowel nucleus and returns one
 * predicted tone; there is no segmentation yet). For single words that
 * predicted tone is directly comparable to ground truth. For double/phrase
 * tokens it is not a sequence prediction — reportToneAudio() in
 * evaluate-toneaudio.mjs quantifies what CAN be said about those (does the
 * one output coincide with the first/last/any target syllable's tone)
 * rather than pretending it's a real multi-syllable score.
 *
 * Praat analyses come from the drop's shared cache (analysis-cache.mjs);
 * features and classification are recomputed from them on every run, so
 * pipeline changes are always measured.
 */
import { readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { extractFeatures, SpeakerNormalizer } from '../../docs/single-word/features.js';
import { classify } from '../../docs/single-word/classifier.js';
import { buildManifest } from './pinyin-segment.mjs';
import { analyzeClips } from './analysis-cache.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Locate the corpus: explicit dir, or the most-recently-modified ToneAudio_* sibling of the repo root. */
export function resolveToneAudioDir (explicit) {
  if (explicit) return explicit;
  const root = join(__dirname, '..', '..');
  const candidates = readdirSync(root)
    .filter(e => /^ToneAudio_/.test(e))
    .map(e => join(root, e))
    .filter(p => existsSync(p));
  if (candidates.length === 0) return null;
  return candidates
    .map(p => ({ p, mtime: statSync(p).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0].p;
}

/** One clip's analysis through the real pipeline. Always returns a record (voiced:false on failure/skip). */
export function classifyToneAudioClip (item, { analysis, failed }) {
  const rec = { token: item.token, cat: item.cat, tones: item.tones,
    askedTones: item.askedTones, mispronounced: item.mispronounced,
    speaker: item.speaker, condition: item.condition };
  if (!analysis) return { ...rec, voiced: false, reason: failed };
  const f = extractFeatures(analysis, new SpeakerNormalizer());
  if (!f.voiced) return { ...rec, voiced: false, reason: f.reason };

  const target = item.tones.length ? item.tones[0] : 1;
  const v = classify(target, f);
  return {
    ...rec, voiced: true, pred: v.bestTone,
    coefs: f.coefs.map(c => +c.toFixed(2)),
    voicedFrameCount: f.voicedFrameCount, vowelCoreFrames: f.vowelCoreFrames
  };
}

/** Every Nth manifest entry, per TONEAUDIO_STRIDE (default 1 = everything) — a quick smoke-test knob. */
export function applyStride (manifest) {
  const stride = Math.max(1, parseInt(process.env.TONEAUDIO_STRIDE || '1', 10));
  return stride === 1 ? manifest : manifest.filter((_, i) => i % stride === 0);
}

/** Features + classification for every clip in the corpus at `dir`, from cached (or freshly run) Praat analyses. */
export async function extractToneAudioFeatures (dir, { jobs = 1, log = () => {} } = {}) {
  const manifest = applyStride(buildManifest(dir));
  log(`${manifest.length} clips (${new Set(manifest.map(m => m.token)).size} distinct tokens)`);
  const analyses = await analyzeClips(dir, manifest.map(m => m.path), { jobs, log });
  return manifest.map(item => classifyToneAudioClip(item, analyses.get(item.path)));
}

export { buildManifest };
