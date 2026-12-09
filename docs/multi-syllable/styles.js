/*
 * Styles for <tone-phrase-trainer>, shipped as a JS string rather than a
 * .css file on purpose: the component is meant to be dropped into other
 * apps (see tone-phrase-trainer.js's header), and a single `import` with no
 * second stylesheet fetch and no relative-path assumptions is what makes
 * that painless. It is injected into the component's shadow root, so none
 * of it can leak out into a host page or be overridden by one.
 *
 * THEMING. Every color reads from a `--tt-*` custom property with a
 * fallback. Custom properties inherit THROUGH the shadow boundary, so a
 * host app themes the component from its own stylesheet without touching
 * this file:
 *
 *   tone-phrase-trainer { --tt-accent: #6d28d9; --tt-radius: 4px; }
 *
 * COLOR — the one rule not to break: green, yellow and red mean good,
 * close and bad, and NOTHING else on the card may use them. Tone identity
 * used to be colour-coded (T1 red … T3 green), which made "this is tone 3"
 * look like "you got it right"; it is no longer coloured at all. Contours
 * are drawn in one neutral palette instead — the target band in --tt-band
 * (Figma teal) on a --tt-plot-bg panel, the learner's line in near-black —
 * and verdicts are the only coloured thing:
 *
 *   verdict -> chip BACKGROUND tint + border
 */

export const COMPONENT_CSS = `
:host {
  display: block;
  font-family: var(--tt-font, -apple-system, "Segoe UI", system-ui, "Helvetica Neue", Arial, sans-serif);
  color: var(--tt-fg, #0f172a);
  --good: var(--tt-good, #16a34a);
  --close: var(--tt-close, #f59e0b);
  --bad: var(--tt-bad, #ef4444);
  --uncertain: var(--tt-uncertain, #94a3b8);
  --good-tint: var(--tt-good-tint, #ecfdf5);
  --close-tint: var(--tt-close-tint, #fffbeb);
  --bad-tint: var(--tt-bad-tint, #fef2f2);
  --uncertain-tint: var(--tt-uncertain-tint, #f8fafc);
  --border: var(--tt-border, #e2e8f0);
  --muted: var(--tt-muted, #64748b);
  --surface: var(--tt-surface, #ffffff);
  --radius: var(--tt-radius, 12px);
}

:host([hidden]) { display: none; }

.root {
  background: var(--surface);
  border: var(--tt-root-border, 1px solid var(--border));
  border-radius: var(--radius);
  padding: var(--tt-root-padding, 1.25rem);
}

.hidden { display: none !important; }

/* ---- phrase header ---- */

.phrase-row {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 0.5rem;
}

/* Pinned to the middle column so it stays centred when hide-nav removes
   the arrows on either side. */
.phrase-display { text-align: center; grid-column: 2; }

.hanzi {
  font-size: 2.75rem;
  line-height: 1.15;
  font-weight: 500;
  letter-spacing: 0.05em;
}

.gloss { color: var(--muted); font-size: 0.95rem; margin-top: 0.15rem; }

.note {
  color: var(--muted);
  font-size: 0.85rem;
  margin-top: 0.5rem;
  text-align: center;
  min-height: 1.1rem;
}

.nav-btn {
  background: transparent;
  border: 1px solid var(--border);
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 50%;
  font-size: 1.4rem;
  line-height: 1;
  cursor: pointer;
  color: var(--muted);
}
.nav-btn:hover:not(:disabled) { background: var(--surface); color: var(--tt-fg, #0f172a); }
.nav-btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* ---- calibration ---- */

.calib-banner {
  border: 1px solid var(--border);
  background: var(--uncertain-tint);
  border-radius: 8px;
  padding: 0.7rem 0.9rem;
  margin-bottom: 0.85rem;
  font-size: 0.9rem;
  color: var(--muted);
}
.calib-banner p { margin: 0 0 0.5rem; }
.calib-banner .tones { white-space: nowrap; }
.calib-banner .progress { font-weight: 600; color: inherit; }
.calib-banner .row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

/* ---- band legend ---- */

.band-legend {
  margin: 0.15rem 0 0.6rem;
  font-size: 0.8rem;
  color: var(--muted, #64748b);
  text-align: center;
}

/* ---- words: one block per word ---- */
/* Columns are sized by syllable count (set inline by _renderWords), so a
   two-syllable word is twice as wide as a one-syllable word. */

.words {
  display: grid;
  grid-template-rows: auto auto;
  column-gap: 0.4rem;
  row-gap: 0.25rem;
  margin: 0.75rem 0 0.5rem;
}

/* Subgrid, so every word's header row is as tall as the tallest one (a chip
   with a sandhi or "or …" line) and the plot panels stay level. */
.word {
  display: grid;
  grid-row: span 2;
  grid-template-rows: subgrid;
  min-width: 0;
}

/* The word's pinyin: its syllables' chips side by side in one cell. */
.word-head {
  display: grid;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  overflow: hidden;
}

/* One panel per word; its syllables' canvases sit in it with no gap, so the
   word reads as one block. */
.word-plot {
  display: grid;
  background: var(--tt-plot-bg, #f0f0f0);
  border-radius: 6px;
  overflow: hidden;
}

/* Fixed HEIGHT, not an aspect ratio. The y axis is a fixed semitone range
   (viz.js's Y_MIN/Y_MAX), so tying cell height to cell width would make the
   same pitch movement render taller in a 2-syllable phrase than in a
   4-syllable one — the learner would read identical productions as
   different-sized errors. A constant height keeps the vertical scale
   comparable across every phrase length; only the time axis compresses. */
.syllable-canvas {
  width: 100%;
  height: var(--tt-plot-height, 180px);
  display: block;
  min-width: 0;
}

/* ---- per-syllable chips (inside the word header) ---- */

.chip {
  border-bottom: 3px solid transparent;
  padding: 0.45rem 0.2rem 0.3rem;
  text-align: center;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.1rem;
  min-width: 0;
}

/* Verdict -> background tint + border. Never text color. */
.chip.good { background: var(--good-tint); border-bottom-color: var(--good); }
.chip.close { background: var(--close-tint); border-bottom-color: var(--close); }
.chip.bad { background: var(--bad-tint); border-bottom-color: var(--bad); }
.chip.uncertain { background: var(--uncertain-tint); border-bottom-color: var(--uncertain); }

.chip .pinyin {
  font-size: 1.1rem;
  font-weight: 500;
  font-feature-settings: "liga" off;
}
/* Neutral: shown, never scored. */
.chip .pinyin.neutral { color: var(--muted); }

/* Thinly attested in the training data (see targets.js attestation()): a
   faint dotted underline, muted rather than coloured — only verdicts get
   colour — and gone entirely under hide-attestation. */
:host(:not([hide-attestation])) .chip .pinyin.thin {
  text-decoration: underline dotted var(--muted);
  text-underline-offset: 0.2em;
}

/* Citation form, shown struck through only when sandhi moved the tone. */
.chip .citation {
  font-size: 0.72rem;
  color: var(--muted);
  text-decoration: line-through;
}

.chip .mark { font-size: 0.78rem; color: var(--muted); }

/* Optional-realization hint (both forms are correct). Muted and italic so
   it reads as "also fine", not as a second thing to produce. */
.chip .alt {
  font-size: 0.72rem;
  color: var(--muted);
  font-style: italic;
}

/* reveal-on-hover: an idle chip holds both a marked (.hint) and a toneless
   (.bare) spelling; show the bare one until the word is revealed (see
   _chipHtml / _bindReveal). Without the attribute .bare never shows. */
.chip .bare { display: none; }
:host([reveal-on-hover]) .word:not(.revealed) .chip .hint { display: none; }
:host([reveal-on-hover]) .word:not(.revealed) .chip .bare { display: inline; }
/* Words are focusable in this mode (tap / Tab to reveal); the ring is
   neutral, never a verdict colour. */
.word:focus-visible { outline: 2px solid var(--muted); outline-offset: 2px; border-radius: 6px; }

/* ---- controls ---- */

.controls {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 1rem;
}

.record-btn {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  padding: 0.7rem 1.25rem;
  font-size: 1rem;
  font-weight: 500;
  background: var(--tt-accent, #000000);
  color: white;
  border: none;
  border-radius: var(--tt-pill-radius, 999px);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  min-height: 44px;
  flex-basis: 100%;
}
.record-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.record-btn.recording { background: var(--bad); }

.record-btn .dot {
  width: 0.9rem;
  height: 0.9rem;
  border-radius: 50%;
  background: #ef4444;
  display: inline-block;
}
.record-btn.recording .dot { animation: tt-pulse 0.9s ease-in-out infinite; }
@keyframes tt-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(1.25); }
}

.ghost-btn {
  background: transparent;
  border: 1px solid var(--tt-fg, #0f172a);
  color: inherit;
  padding: 0.6rem 1.4rem;
  border-radius: var(--tt-pill-radius, 999px);
  cursor: pointer;
  font-size: 0.95rem;
}
.ghost-btn:disabled { opacity: 0.5; cursor: not-allowed; }

/* Play + download travel together; the pair must wrap as a unit, or a narrow
   screen strands a bare icon on the next line with nothing to label it. */
.btn-pair {
  display: inline-flex;
  align-items: stretch;
  gap: 0.25rem;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: 1px solid var(--border);
  color: inherit;
  padding: 0 0.55rem;
  border-radius: 8px;
  cursor: pointer;
  line-height: 0;
}
.icon-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.icon-btn:hover:not(:disabled) { background: var(--border); }

.mic-meter {
  height: 6px;
  background: var(--border);
  border-radius: 3px;
  margin-top: 0.75rem;
  overflow: hidden;
}
.mic-meter > div {
  height: 100%;
  width: 0;
  background: linear-gradient(to right, #22c55e, #f59e0b, #ef4444);
  transition: width 60ms linear;
}

/* ---- summary / status ---- */

.summary { margin-top: 0.9rem; min-height: 1.4rem; font-size: 0.95rem; }
.summary .diagnostic { color: var(--muted); margin-top: 0.3rem; }

/* Segmentation fell back to an even split: the boundaries are a best guess,
   which must be visible as such rather than presented as exact. */
.warn {
  margin-top: 0.5rem;
  font-size: 0.85rem;
  color: #92400e;
  background: var(--close-tint);
  border: 1px solid var(--close);
  border-radius: 6px;
  padding: 0.4rem 0.6rem;
}

.status-row {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.75rem;
  font-size: 0.78rem;
  color: var(--muted);
}

.error {
  margin-top: 0.75rem;
  border: 1px solid #fecaca;
  background: #fef2f2;
  border-radius: 8px;
  padding: 0.6rem 0.8rem;
  font-size: 0.9rem;
}

@media (max-width: 480px) {
  .hanzi { font-size: 2.1rem; }
  .chip .pinyin { font-size: 1rem; }
  .syllable-canvas { height: var(--tt-plot-height, 120px); }
}
`;
