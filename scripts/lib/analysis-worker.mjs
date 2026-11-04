/*
 * analysis-worker.mjs — fork target for parallel Praat analysis. Booted by
 * analyzeClips() in analysis-cache.mjs; never imported by the parent.
 *
 *   PATHS_FILE                — JSON array of clip paths to analyze
 *   SHARD_INDEX / SHARD_COUNT — this worker's slice of them
 *   SHARD_OUT                 — path to write { path: result } JSON
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { analyzeClip } from './analysis-cache.mjs';
import { DEFAULT_PRAAT_WASM } from './corpus-eval.mjs';

const { createPraatWasm } = await import(DEFAULT_PRAAT_WASM);

const idx = parseInt(process.env.SHARD_INDEX, 10);
const count = parseInt(process.env.SHARD_COUNT, 10);
const paths = JSON.parse(readFileSync(process.env.PATHS_FILE, 'utf8')).filter((_, i) => i % count === idx);
const praat = await createPraatWasm();

writeFileSync(process.env.SHARD_OUT, JSON.stringify(Object.fromEntries(paths.map(p => [p, analyzeClip(praat, p)]))));
