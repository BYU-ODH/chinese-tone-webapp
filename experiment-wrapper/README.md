# Tone Tiger — experiment wrapper

Django app that wraps the repo's existing multi-syllable tone trainer for a
pre/post-test learning-outcomes study. Design source: the **Ready for Dev**
section of the [Chinese Tones Figma file](https://www.figma.com/design/m5twcRMeQzUcdot9YusNGC/Chinese-Tones?node-id=947-3203)
(node `947:3203`). Plan and model rationale live in
[`../EXPERIMENT_APP_PLAN.md`](../EXPERIMENT_APP_PLAN.md), section 9 for the
Ready-for-Dev pass.

## What this app does and does not do

The tone engine is **not** vendored here. `docs/multi-syllable/` already ships
`<tone-phrase-trainer>`, a shadow-DOM custom element that records, denoises,
segments, classifies, draws the contour and emits an `attempt` event. This app
is the host around it:

| Concern | Owner |
|---|---|
| Mic, Praat/WASM, segmentation, classification, contour viz, per-syllable verdict | `<tone-phrase-trainer>` |
| Accounts, cohorts, scheduling, practice/test mode, attempt persistence, summaries, history, gamification, faculty authoring | Django |

`STATICFILES_DIRS` points at `../docs`, so the engine serves from one place and
the GitHub Pages demo keeps working. Don't copy those files in.

## Running it

```bash
uv sync
uv run python manage.py migrate
uv run python manage.py seed_demo        # demo course, student, shop
uv run python manage.py import_phrases   # optional: docs/multi-syllable/phrases.js
uv run python manage.py runserver
```

Log in as `student` / `tonetiger`, or `teacher` / `tonetiger` for `/admin/`.

```bash
uv run python manage.py test
```

Server deployment (Podman, Apache, pull-based deploys) is in [`DEPLOY.md`](DEPLOY.md).

## Apps

- **`curriculum`** — `Course`, `Lesson`, `Item`, `ItemSyllable`. `ItemSyllable`
  rows are the editable source of truth; `Item.phrase_json` is a cache of
  exactly the object the component consumes, rebuilt on save.
- **`study`** — `Cohort`, `Participant`, `LessonAssignment` (which enforces the
  day-of-only rule for tests), `LessonProgress`.
- **`practice`** — `PracticeSession`, `ItemAttempt`, `SyllableAttempt`,
  `SpeakerCalibration`. Attempts store the component payload verbatim *and*
  flattened, so the summary can query per-tone accuracy while a later
  re-analysis can still work from what was actually captured.
- **`rewards`** — coins, shop, and the tiger. Severable if that scope is cut.

## Modes

`SessionMode` drives what the learner sees. Practice and guest show pinyin
**with** tone marks; pre-test, test, review and post-test show pinyin
**without** them. Marks are stripped from the phrase data before it reaches the
component (`curriculum/pinyin.py`) — `base`, `tone` and `surfaceTones` are
untouched, so hiding the answer never changes the grading.

## Pages

| Route | Figma frame | |
|---|---|---|
| `/` | Landing Page | |
| `/accounts/login/` | Login Page | |
| `/dashboard/` | Home/Dashboard | Includes the overall-statistics panel |
| `/lessons/<slug>/` | Today's Lesson | |
| `/sessions/<uuid>/` | Frame 129, 130 | No app-bar links while practising |
| `/sessions/<uuid>/done/` | Frame 133 | |
| `/sessions/<uuid>/summary/` | Frame 134 | `?partial=1` returns the body for the Stats pop-up (Frame 135) |
| `/history/` | Frame 136, 135 | "Stats" in the app bar |
| `/words/` | Frame 146 | All Words & All Sentences; `?sort=lesson\|weakest\|recent` |
| pop-up | Frame 145, 147 | Single-item practice: any `data-practice-item="<id>"` opens it (`static/js/item-practice.js`) |

**Extra practice.** The pop-up saves its tries as a `SessionMode.EXTRA`
session with a `focus_item`, and it has no attempt limit. These tries count
toward an item's pass percentage on All Words. They never count toward a
lesson's score, coins, completion, or the lesson statistics
(`practice/stats.py`).

**Word blocks.** The component draws each word as one block, with one header
cell and one plot panel per word. It reads the word boundaries from
`phrase.words` (syllable count per word):
- a vocabulary item is one word;
- for a sentence, the boundaries come from the spaces in its authored pinyin
  (`Item.pinyin_override`, e.g. `Nǐ jiào shénme míngzi?` → `[1, 1, 2, 2]`).

The bands are drawn in one neutral teal and the learner's line in black.
Green, yellow and red always mean a verdict, never a tone.

**Native voice.** Upload a recording to an item's `reference_audio` in the
admin, and the practice card shows **Play native voice** for that item. Items
without a recording show no button.

## Known gaps

- **No native recordings yet.** Every `Item.reference_audio` is empty, so
  **Play native voice** never appears. ("Correct your voice" plays the
  learner's own recording with the pitch corrected, and needs no reference.)
- **Calibration does not persist yet.** `SpeakerCalibration` and the
  rehydration hook in `static/js/practice.js` are in place, but
  `SpeakerNormalizer` has no `toJSON`/`fromJSON`, so nothing is stored.
- **The "Learn ▾" menu's contents aren't in the Figma file.** It lists every
  lesson on the learner's path (locked ones greyed out), then All Words &
  Sentences.
- Coin economy (gold = passed first try, silver = passed on retry) is a
  placeholder reading of the two coin counts in the Figma summary.
