# Adding a curriculum

Vocabulary lists start as CSVs in this folder. Two build scripts turn them into
what the apps load:

| Script | Writes | What it does |
|---|---|---|
| `scripts/build-curricula.mjs` | `docs/multi-syllable/curricula/` | Turns each list into a phrase module and resolves tone sandhi. |
| `scripts/tts/build_native_audio.py` | `docs/native-audio/` | Voices every text for the **Play native voice** button. |

GitHub Pages serves `docs/` and has no build step, so you commit the output of
both scripts. Don't hand-edit any of it: re-run the scripts instead.

## One-time setup

You need `node` and `ffmpeg` on your PATH, plus a Python environment for the
voice model:

```bash
uv venv -p 3.11 ~/venvs/qwentts
VIRTUAL_ENV=~/venvs/qwentts uv pip install qwen-tts soundfile
```

The first run downloads the model (Qwen3-TTS 1.7B, a few GB) from Hugging Face.
After that it runs offline on an Apple-silicon GPU.

## Steps

### 1. Add the CSV

Save the list as UTF-8 in `curricula/`. Use the same columns as the existing
lists:

| Column | Example | Notes |
|---|---|---|
| `Index` | `12` | Row number within the list. |
| `Simplified` | `你好` | The text shown to learners and read by the voice. |
| `Pinyin` | `nǐ hǎo` | One space between **syllables**. |
| `English` | `hello` | The gloss. |
| `Hint` | `Sentence` | A hint that starts with "Sentence" makes the row a sentence. Any other row is one word. |

Write the pinyin the way the existing lists do:

- T3 sandhi in citation form (`nǐ hǎo`, not `ní hǎo`).
- 不 and 一 as they are said (`bú jiàn`, `yí xià`).
- 一 written `yī` is read as a numeral and never changes tone.

If one file holds several lessons, add a column such as `Session` to split it
on. `Amazing_Chinese_Vocabulary List.csv` works this way.

### 2. Register the list

Add an entry to the `lists` array near the bottom of
`scripts/build-curricula.mjs`:

```js
lists.push({
  id: 'my-course-1',              // file name, so keep it a URL-safe slug
  label: 'My course, lesson 1',   // what the demo's picker shows
  rows: parseCsv(readFileSync(join(SRC, 'my-course-1.csv'), 'utf8'))
});
```

Menu order follows the order of the `lists` array.

### 3. Build the phrase modules

```bash
node scripts/build-curricula.mjs
```

The script never guesses. Any row it can't read unambiguously is printed as
`SKIP <list> #<index> <hanzi>: <reason>` and left out. A common reason is
pinyin whose 不/一 tone disagrees with the sandhi rules. Fix the CSV and run the
script again until the skips left are ones you accept.

### 4. Build the native audio

```bash
~/venvs/qwentts/bin/python -I scripts/tts/build_native_audio.py
```

The script picks up every list in `docs/multi-syllable/curricula/index.js`, so
you don't need to edit it. It only synthesizes texts that don't have a clip
yet, at about 1–3 s each. It also deletes clips that no list uses any more.
Each text gets two clips, one per voice: SSB0011 (female) and SSB1365 (male).
The button plays them in turn.

Clips are keyed by the exact hanzi, so:

- A word in two lists shares one clip.
- Changing a word's hanzi gives it a new clip.

### 5. Listen to the new clips

The voice reads the hanzi with its own pronunciation rules, not your pinyin.
A polyphone such as 了, 得 or 还, or a neutral tone, can come out differently
from the curriculum. `git status docs/native-audio` lists the new files, and
the file names start with the toned pinyin.

To find the clips most worth listening to first, run the pitch scorer over
them:

```bash
node scripts/flag-native-audio.mjs
```

It scores each clip the way it would score a learner. It flags syllables
whose pitch sits in another tone's band, and clips it can't measure. Flags
where both voices hear the same wrong tone come first, because those usually
mean the model misread the text. Treat the flags as a listening order, not a
verdict. The scorer flags about 15% of syllables in real native speech and
about 8% in these clips. It also misses wrong readings that keep the right
tones. The script writes `docs/native-audio/flags.json`; commit it with the
clips.

`docs/native-audio/index.html` lists every clip next to the pinyin a learner
should say. A reviewer such as a native-speaker colleague can flag problems
there and copy a report. The page is built in the browser from `clips.json`
and the phrase modules, so it is always current and never needs regenerating.

To redo a bad clip, run:

```bash
~/venvs/qwentts/bin/python -I scripts/tts/build_native_audio.py --only 还是
```

Sampling is seeded, so the same text gives the same output. If a clip is still
wrong after that, you can leave it out: delete its entry from
`docs/native-audio/clips.json` and the button is hidden for that text. That
manual edit lasts only until the next build. You can also upload a human
recording for the item in the wrapper's admin (see below).

`--force` re-synthesizes everything. You only need it after changing the
voices or settings in `build_native_audio.py`.

### 6. Test and commit

```bash
for f in test_*.mjs; do node "$f"; done
```

`test_phrases.mjs` fails if a stored sandhi result drifts from the rules.

Commit these files together:

- the CSV
- `scripts/build-curricula.mjs`
- `docs/multi-syllable/curricula/`
- `docs/native-audio/`

## The experiment wrapper

The wrapper serves the same `docs/native-audio/` files as static files. An
`Item` gets the button whenever its `hanzi` exactly matches a text in
`clips.json`, so there is nothing to copy or import. A recording uploaded to
the item's **Reference audio** field in the admin replaces the synthetic
voices for that item.

The wrapper reads `clips.json` once per process. Restart the server after
deploying new audio.

The wrapper's lessons are authored in its admin, or imported from
`phrases.js` with `manage.py import_phrases`. Adding a CSV here does not add a
lesson there.
