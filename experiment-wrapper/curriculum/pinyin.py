"""
Tone-mark handling for the display layer.

The kickoff notes require that tests and reviews show pinyin *without* tone
marks while practice shows them. `<tone-phrase-trainer>` renders whatever
pinyin string it is given (`spokenPinyin()`), with no attribute to suppress the
diacritic — so rather than reach into its shadow root, we strip the diacritic
from the phrase data before handing it over.

Only the display strings change. `base`, `tone`, `surfaceTones` and
`acceptedTones` are untouched, so segmentation and scoring behave identically
in every mode. That is the whole point: hiding the answer must not change the
grading.
"""

import unicodedata

#: ü must survive decomposition — it is a vowel quality, not a tone mark.
_KEEP = {"̈"}  # combining diaeresis


def strip_tone_marks(text):
    if not text:
        return text
    decomposed = unicodedata.normalize("NFD", text)
    kept = [
        ch
        for ch in decomposed
        if unicodedata.category(ch) != "Mn" or ch in _KEEP
    ]
    return unicodedata.normalize("NFC", "".join(kept))


def phrase_without_tone_marks(phrase):
    """A copy of a component phrase with every displayed pinyin de-marked."""
    out = dict(phrase)
    out["syllables"] = [
        {
            key: (strip_tone_marks(value) if key in ("pinyin", "surfacePinyin", "altPinyin") else value)
            for key, value in syllable.items()
        }
        for syllable in phrase.get("syllables", [])
    ]
    return out


def _letters(text):
    """Lower-case, tone marks and anything but letters removed: 'Shénme?' -> 'shenme'."""
    return "".join(ch for ch in strip_tone_marks(text or "").lower() if ch.isalpha())


def word_lengths(pinyin_text, syllables):
    """
    Syllable count per word, read off authored pinyin whose spaces mark the
    word boundaries ('Nǐ jiào shénme míngzi?' over nǐ·jiào·shén·me·míng·zi ->
    [1, 1, 2, 2]). The component draws each word as one block from this.

    Matched letters-only and tone-mark-blind, so punctuation, capitals and a
    mistyped tone mark in the authored string don't break it. Returns None
    when the words and syllables don't line up, and the caller falls back to
    one word per syllable.
    """
    words = [_letters(w) for w in (pinyin_text or "").split()]
    words = [w for w in words if w]
    sylls = [_letters(s) for s in syllables]
    lengths = []
    i = 0
    for word in words:
        joined = ""
        start = i
        while i < len(sylls) and len(joined) < len(word):
            joined += sylls[i]
            i += 1
        if joined != word:
            return None
        lengths.append(i - start)
    if i != len(sylls) or not lengths:
        return None
    return lengths
