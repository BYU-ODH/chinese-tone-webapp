/*
 * Regression test for feedback.js — the coaching sentence must describe the
 * same match that set the verdict and drew the line.
 *
 * The case that prompted it came from native-speaker testing: a level 中 drawn
 * slightly above the T1 band, marked "Almost", and told to "hold the pitch
 * steady up high". The shape was right; only the height missed.
 *
 * No Praat/WASM needed: synthetic feature structs, as in test_tone_match.mjs.
 *
 * Run from the project root:
 *   node test_feedback.mjs
 */

import { TONE_MODES, buildReferences, matchSyllable } from './docs/single-word/tone-match.js';
import { explainMatch } from './docs/single-word/feedback.js';
import { classify } from './docs/single-word/classifier.js';

let failures = 0;
function check (cond, msg) {
  if (cond) { console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); }
}
function section (name) { console.log(`\n${name}`); }

function feats (coefs, dur = 110) {
  return {
    voiced: true, coefs, voicedFrameCount: dur, registerTrusted: true,
    offset: coefs.reduce((a, b) => a + b, 0)
  };
}

function explain (tone, coefs) {
  const f = feats(coefs);
  const m = matchSyllable(f, buildReferences(tone));
  return { m, why: explainMatch(f, m, { targetTone: tone, classified: classify(tone, f) }) };
}

const T1 = TONE_MODES[1].shapes[0].coefs;
const T4 = TONE_MODES[4].shapes[0].coefs;

/* ------------------------------------------------------------------ */
section('good needs no tip');
{
  const { m, why } = explain(1, T1);
  check(m.verdict === 'good' && why.kind === null && why.message === null,
    'the reference itself scores good with no message');
}

/* ------------------------------------------------------------------ */
section('right shape, too high: the 中 report');
{
  // Level, perfectly T1-shaped, 4.5 ST above the band: the ±2 ST slack
  // absorbs two, leaving a pure height miss of 2.5 ST.
  const high = [T1[0] + 4.5, T1[1], T1[2], T1[3]];
  const { m, why } = explain(1, high);
  check(m.verdict === 'close', `scores close (rms ${m.rms.toFixed(2)})`);
  check(Math.abs(m.heightOffset - 2.5) < 1e-6 && m.shapeRms < 1e-6,
    'the miss decomposes as all height, no shape');
  check(why.kind === 'height', 'kind is height');
  check(/above/.test(why.message) && !/steady/i.test(why.message),
    `says the line is above the band, not to hold it steady: "${why.message}"`);

  const low = [T1[0] - 4.5, T1[1], T1[2], T1[3]];
  const w2 = explain(1, low).why;
  check(w2.kind === 'height' && /below/.test(w2.message), 'the mirror case says below');
}

/* ------------------------------------------------------------------ */
section('wrong shape: names the part that differs');
{
  const rising = [T1[0], 4.5, T1[2], T1[3]];
  const { m, why } = explain(1, rising);
  check(m.verdict !== 'good', `a rising T1 is not good (rms ${m.rms.toFixed(2)})`);
  check(why.kind === 'shape' && /upward/.test(why.message), `shape tip: "${why.message}"`);
}

/* ------------------------------------------------------------------ */
section('wrong tone: a real tone error is called one');
{
  // T1's close band is wide enough (3.87 ST RMS) that a canonical T4 lands in
  // it — which is exactly why the tip must say "tone 4" rather than "almost".
  const { m, why } = explain(1, T4);
  check(m.verdict !== 'good', `a T4 offered as T1 is not good (${m.verdict})`);
  check(why.kind === 'tone' && why.heardTone === 4, 'heard as tone 4');
  check(/tone 4/.test(why.message), `says so: "${why.message}"`);
}
{
  // An accepted alternative is never "heard instead".
  const f = feats(T4);
  const m = matchSyllable(f, buildReferences(1));
  const why = explainMatch(f, m, { targetTone: 1, acceptedTones: [1, 4] });
  check(why.kind !== 'tone', 'a tone in acceptedTones is not reported as heard instead');
}

/* ------------------------------------------------------------------ */
section('the categories are exhaustive for non-good verdicts');
{
  let missing = 0;
  for (const tone of [1, 2, 3, 4]) {
    for (let c0 = -8; c0 <= 8; c0 += 2) {
      for (let c1 = -6; c1 <= 6; c1 += 2) {
        for (let c2 = -4; c2 <= 4; c2 += 2) {
          const { m, why } = explain(tone, [c0, c1, c2, 0]);
          if (m.verdict !== 'good' && !(why.kind && why.message)) missing++;
        }
      }
    }
  }
  check(missing === 0, `every non-good verdict carries a kind and a message (${missing} missing)`);
}

console.log('\n' + '='.repeat(40));
console.log(failures === 0 ? 'All checks passed.' : `${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
