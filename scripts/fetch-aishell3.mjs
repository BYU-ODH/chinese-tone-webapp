#!/usr/bin/env node
/*
 * fetch-aishell3.mjs — get AISHELL-3 (218 native Mandarin speakers reading
 * sentences, Apache-2.0; Shi et al., Interspeech 2021) and choose the fixed,
 * stratified sample evaluate-aishell3.mjs scores.
 *
 * 1. Download the official 19 GB archive next to DEST (resumable: re-running
 *    continues a partial download), check its SHA-256 against the published
 *    one, and extract it into DEST (~27 GB). The unpacked Hugging Face mirror
 *    (AISHELL/AISHELL-3) is NOT used: it holds only the first 100 clips per
 *    speaker and misplaces speakers between splits.
 * 2. Write DEST/sample.json: per speaker, every 2-syllable utterance plus the
 *    first PER_BAND utterances (by id) in each longer length band.
 *    Deterministic, so a re-run chooses the same clips.
 *
 * AISHELL-3 tone labels are SURFACE tones, as heard (你好 = ni2 hao3,
 * 一个 = yi2 ge4), with 5 = neutral.
 *
 *   node scripts/fetch-aishell3.mjs [destDir]     # default ~/datasets/AISHELL-3/data
 *   AISHELL3_PER_BAND=10 node scripts/fetch-aishell3.mjs   # re-sample, no re-download
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

const ARCHIVE = 'https://huggingface.co/datasets/SMIIP-lab/AISHELL-3/resolve/main/data_aishell3.tgz';
const SHA256 = 'be2507d431ad59419ec871e60674caedb2b585f84ffa01fe359784686db0e0cc';
const DEST = process.argv[2] || join(homedir(), 'datasets', 'AISHELL-3', 'data');
const TGZ = join(dirname(DEST), 'data_aishell3.tgz');
const PER_BAND = parseInt(process.env.AISHELL3_PER_BAND || '6', 10);
const BANDS = [[3, 4], [5, 6], [7, 8], [9, 12]];

function download () {
  mkdirSync(DEST, { recursive: true });
  console.log(`downloading ${ARCHIVE}\n  → ${TGZ} (19 GB, resumable)`);
  // curl's own --retry does not cover a connection reset mid-transfer, so
  // resume (-C -) from what is already on disk until it completes.
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync('curl', ['-fsSL', '--retry', '5', '-C', '-', '-o', TGZ, ARCHIVE], { stdio: 'inherit' });
      break;
    } catch (e) {
      if (attempt >= 20) throw e;
      console.log(`  download interrupted (curl exit ${e.status}); resuming, attempt ${attempt + 1}`);
    }
  }
  console.log('verifying checksum…');
  const got = execFileSync('shasum', ['-a', '256', TGZ], { encoding: 'utf8' }).split(' ')[0];
  if (got !== SHA256) throw new Error(`checksum mismatch: got ${got}, expected ${SHA256} — delete ${TGZ} and retry`);
  console.log(`checksum OK; extracting into ${DEST} (~27 GB)…`);
  execFileSync('tar', ['-xzf', TGZ, '-C', DEST], { stdio: 'inherit' });
}

/** content.txt line → { id, speaker, split, chars, pinyin[] } */
export function parseContent (split, text) {
  return text.trim().split('\n').map(line => {
    const [file, rest] = line.split('\t');
    const tokens = rest.trim().split(/\s+/);
    const chars = [];
    const pinyin = [];
    for (let i = 0; i + 1 < tokens.length; i += 2) { chars.push(tokens[i]); pinyin.push(tokens[i + 1]); }
    const id = file.replace(/\.wav$/, '');
    return { id, speaker: id.slice(0, 7), split, chars: chars.join(''), pinyin };
  });
}

function main () {
  if (!existsSync(join(DEST, 'train', 'content.txt'))) download();

  const utts = ['train', 'test'].flatMap(split =>
    parseContent(split, readFileSync(join(DEST, split, 'content.txt'), 'utf8')));
  const chosen = [];
  for (const speaker of [...new Set(utts.map(u => u.speaker))].sort()) {
    const mine = utts.filter(u => u.speaker === speaker).sort((a, b) => a.id.localeCompare(b.id));
    chosen.push(...mine.filter(u => u.pinyin.length === 2));
    for (const [lo, hi] of BANDS) {
      chosen.push(...mine.filter(u => u.pinyin.length >= lo && u.pinyin.length <= hi).slice(0, PER_BAND));
    }
  }
  const missing = chosen.filter(u => !existsSync(join(DEST, u.split, 'wav', u.speaker, `${u.id}.wav`)));
  writeFileSync(join(DEST, 'sample.json'), JSON.stringify({ perBand: PER_BAND, bands: BANDS, utterances: chosen }));
  console.log(`${chosen.length} utterances from ${new Set(chosen.map(u => u.speaker)).size} speakers ` +
    `(${missing.length} not on disk); manifest ${join(DEST, 'sample.json')}`);
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) main();
