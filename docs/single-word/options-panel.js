/*
 * options-panel.js — the Options button and dialog for config.js (issue #11),
 * shared by the single-word page and <tone-phrase-trainer>.
 *
 * Built entirely from PARAMS/GROUPS, so a parameter added to the schema shows
 * up here with no UI work. Self-contained on purpose: mountOptions() injects
 * its own small stylesheet into whatever root it is mounted in — the page's
 * <head>, or the component's shadow root, which page CSS cannot reach.
 *
 * WHAT THE HOST STILL OWNS. This module only edits CONFIG (and persists it).
 * Re-scoring the last attempt when a value changes is the host's job, via
 * onConfigChange + requiredAction, because only the host has the attempt.
 *
 * PERSISTENCE. One localStorage key for both apps (same origin), holding only
 * the values that differ from the defaults. It is loaded the first time a
 * panel is mounted, so an embedding that never mounts one — the experiment
 * wrapper — always runs the shipped defaults, whatever a researcher tried on
 * the demo pages in the same browser.
 *
 * VISIBLE WHEN NON-DEFAULT. The button reads "Options (3 changed)" whenever
 * anything differs from the defaults, so a screenshot or a report from a
 * tweaked session can't be mistaken for shipped behaviour. Muted styling: the
 * green/amber/red rule (docs/multi-syllable/styles.js) reserves colour for
 * verdicts.
 */

import {
  PARAMS, GROUPS, GROUP_NOTES, DEFAULTS, CONFIG, setConfig, resetConfig,
  onConfigChange, configDiff, isActive
} from './config.js';

export const STORAGE_KEY = 'tone-trainer-options';

/* localStorage, or null where touching it throws (sandboxed iframes, some
 * privacy modes). Settings then simply don't persist. */
function defaultStorage () {
  try { return globalThis.localStorage || null; } catch { return null; }
}

/** Apply saved settings, ignoring anything unparseable. Returns the changed keys. */
export function loadSettings (storage = defaultStorage()) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
    // setConfig validates each value, so a stale key from an older schema,
    // or a hand-edited value, is dropped rather than trusted.
    return saved && typeof saved === 'object' ? setConfig(saved) : [];
  } catch {
    return [];
  }
}

/** Save the current non-default values; an all-default config clears the key. */
export function saveSettings (storage = defaultStorage()) {
  if (!storage) return;
  const diff = configDiff();
  try {
    if (Object.keys(diff).length) storage.setItem(STORAGE_KEY, JSON.stringify(diff));
    else storage.removeItem(STORAGE_KEY);
  } catch { /* quota or privacy mode: the session still works, just unsaved */ }
}

/** The button's text: the count of non-default values is the indicator. */
export function optionsLabel (changed = Object.keys(configDiff()).length) {
  return changed ? `Options (${changed} changed)` : 'Options';
}

/* Load once, then save on every change, no matter how many panels mount. */
let persisting = false;
function persist () {
  if (persisting) return;
  persisting = true;
  loadSettings();
  onConfigChange(() => saveSettings());
}

/** A value as the dialog shows it: "on", a choice's label, or "0.7 s". */
function formatValue (p, v) {
  if (p.type === 'boolean') return v ? 'on' : 'off';
  if (p.type === 'select') return p.choices.find(c => c.value === v)?.label ?? String(v);
  return p.unit ? `${v} ${p.unit}` : String(v);
}

const CSS = `
.opt-button {
  font: inherit; font-size: 0.8rem; color: inherit; background: transparent;
  border: 1px solid currentColor; border-radius: 999px; padding: 0.2rem 0.7rem;
  cursor: pointer; opacity: 0.75;
}
.opt-button:hover { opacity: 1; }
/* Non-default settings: louder, but still not a verdict colour. */
.opt-button.changed { opacity: 1; font-weight: 600; border-style: dashed; }
.opt-dialog {
  /* Explicit colours: the dialog inherits from wherever it is mounted, which
     can be the dark page header. */
  color: #0f172a; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px;
  padding: 0; width: min(40rem, 94vw); max-height: 88vh;
  font-family: -apple-system, "Segoe UI", system-ui, "Helvetica Neue", Arial, sans-serif;
  font-size: 0.9rem; text-align: left;
}
.opt-dialog::backdrop { background: rgba(15, 23, 42, 0.35); }
.opt-dialog form { display: flex; flex-direction: column; max-height: 88vh; }
.opt-head, .opt-foot { padding: 0.9rem 1.1rem; }
.opt-head h2 { margin: 0 0 0.3rem; font-size: 1.05rem; }
.opt-head p, .opt-help, .opt-note { margin: 0; color: #64748b; }
.opt-body { overflow-y: auto; padding: 0 1.1rem; border-block: 1px solid #e2e8f0; }
.opt-group { border-bottom: 1px solid #f1f5f9; padding: 0.4rem 0; }
.opt-group:last-child { border-bottom: 0; }
.opt-group > summary { cursor: pointer; font-weight: 600; padding: 0.3rem 0; }
.opt-count { font-weight: 400; color: #64748b; }
/* A <span> shown as a block: <summary> may only hold phrasing content. */
.opt-group-note {
  display: block; margin: 0.15rem 0 0 1.1rem;
  font-weight: 400; font-size: 0.8rem; color: #64748b;
}
.opt-field { padding: 0.45rem 0 0.45rem 0.9rem; border-left: 3px solid transparent; }
.opt-field.changed { border-left-color: #64748b; }
.opt-field[hidden] { display: none; }
.opt-row { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.opt-label { font-weight: 500; }
.opt-input { display: inline-flex; align-items: center; gap: 0.35rem; white-space: nowrap; }
.opt-input input[type=number] { width: 6.5rem; }
.opt-input input, .opt-input select { font: inherit; }
/* Fixed width, empty or not, so the inputs line up in a column. */
.opt-unit { color: #64748b; font-size: 0.8rem; min-width: 2.6rem; }
.opt-help { font-size: 0.8rem; margin-top: 0.2rem; }
.opt-note { font-size: 0.75rem; font-style: italic; }
.opt-default {
  font: inherit; font-size: 0.75rem; color: #475569; background: none; border: 0;
  padding: 0; cursor: pointer; text-decoration: underline dotted;
}
.opt-foot { display: flex; gap: 0.5rem; justify-content: flex-end; flex-wrap: wrap; }
.opt-foot button {
  font: inherit; background: transparent; color: inherit; cursor: pointer;
  border: 1px solid #cbd5e1; border-radius: 8px; padding: 0.4rem 0.8rem;
}
.opt-foot button:disabled { opacity: 0.5; cursor: default; }
`;

function el (tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/* One field: its input, its "changed" marker (which resets it), its help. */
function buildField (p) {
  let input;
  if (p.type === 'boolean') {
    input = el('input', { type: 'checkbox' });
  } else if (p.type === 'select') {
    input = el('select', {}, ...p.choices.map(c => new Option(c.label, c.value)));
  } else {
    // Committed on `change`, never per keystroke: a reanalyze value re-runs
    // Praat, and "1" on the way to "15" is not a value anyone asked for.
    input = el('input', { type: 'number', min: p.min, max: p.max, step: p.step });
  }
  input.addEventListener('change', () => {
    setConfig({ [p.key]: p.type === 'boolean' ? input.checked : input.value });
    // setConfig may have clamped or rejected it; show what actually applies.
    refreshField(field);
  });

  const reset = el('button', { type: 'button', className: 'opt-default',
    textContent: `changed · reset to ${formatValue(p, p.default)}` });
  reset.addEventListener('click', () => setConfig({ [p.key]: p.default }));

  const help = el('p', { className: 'opt-help' });
  const field = el('div', { className: 'opt-field' },
    el('label', { className: 'opt-row' },
      el('span', { className: 'opt-label', textContent: p.label }),
      el('span', { className: 'opt-input' }, input,
        el('span', { className: 'opt-unit', textContent: p.unit || '' }))),
    reset, help);
  if (p.applies === 'record') {
    field.append(el('p', { className: 'opt-note', textContent: 'Applies from the next recording.' }));
  }
  field._param = p;
  field._input = input;
  field._reset = reset;
  field._help = help;
  return field;
}

function refreshField (field) {
  const p = field._param;
  const v = CONFIG[p.key];
  if (p.type === 'boolean') field._input.checked = v;
  else field._input.value = String(v);
  const changed = !Object.is(v, DEFAULTS[p.key]);
  field.classList.toggle('changed', changed);
  field._reset.hidden = !changed;
  field.hidden = !isActive(p);
  // A select's help includes what the chosen alternative does.
  const choice = p.type === 'select' ? p.choices.find(c => c.value === v) : null;
  field._help.textContent = choice?.help ? `${p.help} ${choice.label}: ${choice.help}` : p.help;
}

/**
 * Mount an Options button (and its dialog) into `slot`, styling it inside
 * `root` (a Document or a ShadowRoot). Loads saved settings the first time.
 * Returns { button, dialog, destroy }.
 */
export function mountOptions (root, slot) {
  persist();

  const styleHost = root.head || root;
  if (!styleHost.querySelector('style[data-options-panel]')) {
    const style = el('style', { textContent: CSS });
    style.dataset.optionsPanel = '';
    styleHost.append(style);
  }

  const button = el('button', { type: 'button', className: 'opt-button' });
  const fields = PARAMS.map(buildField);
  const groups = GROUPS.map(g => {
    const mine = fields.filter(f => f._param.group === g);
    const count = el('span', { className: 'opt-count' });
    // The note sits inside <summary> so it reads while the section is closed:
    // it's how a researcher decides which section to open.
    const details = el('details', { className: 'opt-group' },
      el('summary', {}, g, ' ', count,
        el('span', { className: 'opt-group-note', textContent: GROUP_NOTES[g] })),
      ...mine);
    return { details, count, mine };
  });

  const resetAll = el('button', { type: 'button', textContent: 'Reset to defaults' });
  const copy = el('button', { type: 'button', textContent: 'Copy settings',
    title: 'Copy the non-default values as JSON' });
  const close = el('button', { type: 'submit', textContent: 'Close' });
  const dialog = el('dialog', { className: 'opt-dialog' },
    el('form', { method: 'dialog' },
      el('div', { className: 'opt-head' },
        el('h2', { textContent: 'Options' }),
        el('p', { textContent: 'Research settings for evaluation, feedback and display. ' +
          'A change re-scores your last attempt straight away and is saved in this browser. ' +
          'Changed values are marked; the defaults are what ships.' })),
      el('div', { className: 'opt-body' }, ...groups.map(g => g.details)),
      el('div', { className: 'opt-foot' }, resetAll, copy, close)));

  // Keys typed into the dialog belong to it. Without this, the hosts' window
  // shortcuts (hold Space to record, arrows to change word) would fire from a
  // focused field — and inside a shadow root document.activeElement is the
  // host element, so their "is the user typing?" check can't see the input.
  for (const type of ['keydown', 'keyup']) {
    dialog.addEventListener(type, e => e.stopPropagation());
  }

  const refresh = () => {
    fields.forEach(refreshField);
    for (const g of groups) {
      const n = g.mine.filter(f => f.classList.contains('changed')).length;
      g.count.textContent = n ? `(${n} changed)` : '';
    }
    const n = Object.keys(configDiff()).length;
    button.textContent = optionsLabel(n);
    button.classList.toggle('changed', n > 0);
    button.title = n ? 'Some settings differ from the defaults' : 'Research settings';
    resetAll.disabled = n === 0;
  };

  button.addEventListener('click', () => {
    // Open the sections that hold changes, so they are what one sees first.
    for (const g of groups) g.details.open ||= g.count.textContent !== '';
    dialog.showModal();
  });
  resetAll.addEventListener('click', () => resetConfig());
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(configDiff(), null, 2));
      copy.textContent = 'Copied';
    } catch (err) {
      console.warn('Copy failed:', err);
      copy.textContent = 'Copy failed';
    }
    setTimeout(() => { copy.textContent = 'Copy settings'; }, 1500);
  });

  const unsubscribe = onConfigChange(refresh);
  refresh();
  slot.append(button, dialog);

  return {
    button,
    dialog,
    destroy () {
      unsubscribe();
      button.remove();
      dialog.remove();
    }
  };
}
