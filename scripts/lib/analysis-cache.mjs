/*
 * analysis-cache.mjs — one on-disk cache of raw Praat analyses per ToneAudio
 * drop, shared by every script that reads one (evaluate-toneaudio,
 * evaluate-native-acceptance, tune-segmentation*).
 *
 * Only the Praat analysis is cached — the pitch/intensity/harmonicity tracks,
 * a pure function of the audio and the analysis script. Features, segmentation,
 * classification and scoring are recomputed from it on every run, so a change
 * to any of that code is always measured, never masked by a cache.
 *
 * What can still go stale, and how each is caught:
 *   - a clip edited, replaced or re-exported: entries are keyed by path and
 *     carry the file's size + mtime; a mismatch re-analyzes that clip.
 *   - a clip removed or added: only clips asked for are returned; missing
 *     ones are analyzed and added.
 *   - the analysis itself changing (praat-analysis.js, the m4a decode, the
 *     Praat build): the cache file carries a fingerprint of all three, and a
 *     mismatch discards the whole file.
 *
 * Failed loads/analyses are cached too (as `failed`), under the same keys, so a
 * clip Praat cannot read is not retried every run — but is retried as soon as
 * the file or the fingerprint changes.
 *
 *   TONEAUDIO_CACHE=0   ignore the cache for reading (re-analyze everything,
 *                       then rewrite it)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, renameSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fork, execFileSync } from 'node:child_process';

import { buildAnalysisScript, parseAnalysisOutput } from '../../docs/single-word/praat-analysis.js';
import { DEFAULT_PRAAT_WASM, quiet } from './corpus-eval.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

/* Praat reads mp3 and wav but not AAC, so .m4a (phone voice memos, the
 * TongTong drop) is decoded to 16-bit mono WAV through ffmpeg first. Part of
 * the fingerprint: change it and every m4a analysis is stale. */
const M4A_DECODE = ['-f', 'wav', '-acodec', 'pcm_s16le', '-ac', '1'];

/** One clip's bytes plus the filename hint praat.readAudio sniffs the format from. */
export function readClip (path) {
  const m4a = /\.m4a$/i.test(path);
  const buf = m4a
    ? execFileSync('ffmpeg', ['-v', 'error', '-i', path, ...M4A_DECODE, '-'], { maxBuffer: 1 << 28 })
    : readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return { ab, name: m4a || /\.wav$/i.test(path) ? '/tmp/clip.wav' : '/tmp/clip.mp3' };
}

/** Analyze one clip: { analysis } or { failed: reason }. */
export function analyzeClip (praat, path) {
  try {
    const { ab, name } = readClip(path);
    const sound = quiet(() => praat.readAudio(ab, name));
    if (!sound) return { failed: 'load-failed' };
    const analysis = parseAnalysisOutput(quiet(() => praat.run(buildAnalysisScript(sound.id))));
    quiet(() => praat.removeAll());
    return { analysis };
  } catch (e) {
    quiet(() => { try { praat.removeAll(); } catch { /* ignore */ } });
    return { failed: 'error:' + (e && e.message ? e.message.slice(0, 60) : 'unknown') };
  }
}

let fingerprintMemo = null;
/** Hash of everything that determines an analysis besides the audio itself. */
export function analysisFingerprint () {
  if (fingerprintMemo) return fingerprintMemo;
  const h = createHash('sha256');
  h.update(readFileSync(join(ROOT, 'docs', 'single-word', 'praat-analysis.js')));
  h.update(JSON.stringify(M4A_DECODE));
  const wasmJs = DEFAULT_PRAAT_WASM;
  h.update(readFileSync(wasmJs));
  for (const f of ['praat.mjs', 'praat.wasm']) {
    const p = join(dirname(wasmJs), '..', 'dist', f);
    h.update(existsSync(p) ? readFileSync(p) : `missing:${f}`);
  }
  fingerprintMemo = h.digest('hex').slice(0, 16);
  return fingerprintMemo;
}

/* Named after the corpus folder unless the caller names it (a folder called
 * "hf" says nothing about what is in it). */
export const cachePathFor = (dir, name = basename(dir)) => join(ROOT, '.tone-cache', `analysis-${name}.json`);

const fileKey = path => { const s = statSync(path); return { size: s.size, mtimeMs: s.mtimeMs }; };

function loadCache (path, refresh, log) {
  const empty = { fingerprint: analysisFingerprint(), entries: {} };
  if (refresh || process.env.TONEAUDIO_CACHE === '0' || !existsSync(path)) return empty;
  const cached = JSON.parse(readFileSync(path, 'utf8'));
  if (cached.fingerprint !== empty.fingerprint) {
    log(`analysis cache ${basename(path)} is from a different analysis setup (${cached.fingerprint} ≠ ${empty.fingerprint}); discarding it`);
    return empty;
  }
  return cached;
}

/* Written to a temp file and renamed, so an interrupted run never leaves a
 * truncated cache behind. */
function saveCache (path, dir, cache) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...cache, dir, updatedAt: new Date().toISOString() }));
  renameSync(tmp, path);
}

async function analyzeSerial (paths) {
  const { createPraatWasm } = await import(DEFAULT_PRAAT_WASM);
  const praat = await createPraatWasm();
  return Object.fromEntries(paths.map(p => [p, analyzeClip(praat, p)]));
}

async function analyzeParallel (paths, jobs, log) {
  const outDir = mkdtempSync(join(tmpdir(), 'ta-analysis-'));
  const listPath = join(outDir, 'paths.json');
  writeFileSync(listPath, JSON.stringify(paths));
  const worker = join(__dirname, 'analysis-worker.mjs');
  let done = 0;
  const runs = Array.from({ length: jobs }, (_, i) => {
    const out = join(outDir, `shard-${i}.json`);
    const child = fork(worker, [], {
      env: { ...process.env, SHARD_INDEX: String(i), SHARD_COUNT: String(jobs), SHARD_OUT: out, PATHS_FILE: listPath },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    return new Promise((resolve, reject) => {
      child.on('exit', code => {
        if (code !== 0) return reject(new Error(`analysis worker ${i} exited with code ${code}`));
        log(`  worker ${++done}/${jobs} finished`);
        resolve(JSON.parse(readFileSync(out, 'utf8')));
      });
      child.on('error', reject);
    });
  });
  return Object.assign({}, ...(await Promise.all(runs)));
}

/**
 * Raw Praat analyses for `paths` (all inside `dir`), from the drop's cache
 * where still valid, otherwise analyzed (in parallel with jobs > 1) and added
 * to it. refresh: ignore what is cached and re-analyze (then rewrite it).
 * cacheName: the cache file's name, if the folder's own name is not one.
 * Returns Map path → { analysis } | { failed }.
 */
export async function analyzeClips (dir, paths, { jobs = 1, refresh = false, cacheName, log = () => {} } = {}) {
  const path = cachePathFor(dir, cacheName);
  const cache = loadCache(path, refresh, log);
  const keys = new Map(paths.map(p => [p, fileKey(p)]));
  const rel = p => relative(dir, p);
  const valid = p => {
    const e = cache.entries[rel(p)];
    const k = keys.get(p);
    return e && e.size === k.size && e.mtimeMs === k.mtimeMs;
  };
  const todo = paths.filter(p => !valid(p));
  log(`analysis cache: ${paths.length - todo.length}/${paths.length} clips reused, ${todo.length} to analyze`);

  if (todo.length) {
    const fresh = jobs > 1 && todo.length > jobs
      ? await analyzeParallel(todo, jobs, log)
      : await analyzeSerial(todo);
    for (const p of todo) cache.entries[rel(p)] = { ...keys.get(p), ...fresh[p] };
    saveCache(path, dir, cache);
  }
  return new Map(paths.map(p => [p, cache.entries[rel(p)]]));
}
