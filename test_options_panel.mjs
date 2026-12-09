/*
 * Regression test for options-panel.js's pure parts (issue #11): saving and
 * loading settings, and the "Options (N changed)" indicator. The dialog itself
 * needs a DOM and was checked in a browser.
 *
 * Run from the project root:
 *   node test_options_panel.mjs
 */

import { CONFIG, DEFAULTS, setConfig, resetConfig } from './docs/single-word/config.js';
import {
  STORAGE_KEY, loadSettings, saveSettings, optionsLabel
} from './docs/single-word/options-panel.js';

let failures = 0;
function check (cond, msg) {
  if (cond) { console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); }
}
function section (name) { console.log(`\n${name}`); }

/** A localStorage stand-in. */
function fakeStorage (initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: k => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k)
  };
}

section('indicator');
resetConfig();
check(optionsLabel() === 'Options', 'all defaults: plain "Options"');
setConfig({ toleranceScale: 1.5, verdictModel: 'classifier', denoise: false });
check(optionsLabel() === 'Options (3 changed)', 'counts the non-default values');
setConfig({ toleranceScale: DEFAULTS.toleranceScale });
check(optionsLabel() === 'Options (2 changed)', 'a value set back to its default no longer counts');

section('save');
let store = fakeStorage();
saveSettings(store);
check(JSON.stringify(JSON.parse(store.getItem(STORAGE_KEY))) ===
  JSON.stringify({ denoise: false, verdictModel: 'classifier' }),
  'saves only the non-default values');
resetConfig();
saveSettings(store);
check(store.getItem(STORAGE_KEY) === null, 'all defaults clears the key');
saveSettings(null);
check(true, 'no storage: saving is a no-op');
const full = { ...fakeStorage(), setItem () { throw new Error('quota'); } };
setConfig({ denoise: false });
saveSettings(full);
check(true, 'a throwing storage (quota, privacy mode) is swallowed');

section('load');
resetConfig();
store = fakeStorage({
  [STORAGE_KEY]: JSON.stringify({
    toleranceScale: 2, segmenter: 'peaks',
    retiredKey: 5,            // from an older schema
    maxShiftSt: 999,          // out of range: clamped
    fitOrder: 'septic'        // not a choice: dropped
  })
});
const changed = loadSettings(store);
check(CONFIG.toleranceScale === 2 && CONFIG.segmenter === 'peaks', 'restores saved values');
check(CONFIG.maxShiftSt === 6, 'clamps an out-of-range value');
check(CONFIG.fitOrder === DEFAULTS.fitOrder && !('retiredKey' in CONFIG),
  'ignores unknown keys and invalid values');
check(changed.length === 3, 'returns the keys that changed');

resetConfig();
check(loadSettings(fakeStorage({ [STORAGE_KEY]: '{not json' })).length === 0, 'corrupt JSON is ignored');
check(loadSettings(fakeStorage({ [STORAGE_KEY]: '[1,2]' })).length === 0, 'non-object JSON is ignored');
check(loadSettings(fakeStorage()).length === 0, 'nothing saved: nothing changes');
check(loadSettings(null).length === 0, 'no storage: nothing changes');

section('round trip');
resetConfig();
setConfig({ correctionTarget: 'centre', pitchFloorHz: 60, micDsp: true });
store = fakeStorage();
saveSettings(store);
const saved = { ...CONFIG };
resetConfig();
loadSettings(store);
check(Object.keys(saved).every(k => Object.is(saved[k], CONFIG[k])), 'save then load reproduces CONFIG');
resetConfig();

console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks passed.');
process.exit(failures ? 1 : 0);
