"""
build_native_audio.py — voice every text the apps can show, for the
"Play native voice" button, in two cloned voices:

    docs/native-audio/<voice>/<key>.mp3
    docs/native-audio/clips.json    {"voices": [...], "clips": {hanzi: key}}

The output is COMMITTED, because GitHub Pages serves docs/ with no build
step. The experiment wrapper serves the same files (docs/ is one of its
STATICFILES_DIRS), so it needs no copy of them.

Usage (after scripts/build-curricula.mjs, so new lists are included):

    uv venv -p 3.11 ~/venvs/qwentts && VIRTUAL_ENV=~/venvs/qwentts uv pip install qwen-tts soundfile
    ~/venvs/qwentts/bin/python -I scripts/tts/build_native_audio.py

Needs node and ffmpeg on PATH. A re-run only synthesizes clips that are
missing, and deletes clips no text uses any more, so on unchanged content it
makes no diff. --force re-synthesizes everything: use it after changing the
voices or settings below, since an existing file is never re-checked.

The texts come from native-audio-items.mjs (the built-in phrases, every list
in curricula/index.js, and the single-word WORDS). Clips are keyed by the
exact hanzi string, because that is what the voice reads: the same word in
two lists shares one clip, and editing a word's hanzi gives it a new clip.
A key is the toned pinyin for readability plus a hash of the hanzi, so
homophones (他/她) and re-ordered lists never collide or rename files.

Voice: Qwen3-TTS-12Hz-1.7B-Base (Apache-2.0), cloning two AISHELL-3
(Apache-2.0) speakers from the clips in refs/: SSB0011 (female, northern,
picked by a native speaker for good tones) and SSB1365 (male, northern).
These are the qwen3-clone-* voices of the 2026-11-11 TTS audition, with the
same seed and sampling. The button alternates them, female first.

What the voice says is NOT checked against the curriculum. The model reads
hanzi with its own G2P, so a polyphone (了, 得, 还) or a neutral tone can
come out differently from the curriculum's pinyin. Listen to new clips
before shipping them; to replace a bad one, re-run with --only <hanzi>,
which re-synthesizes just that text (sampling is seeded, so change
QWEN_SAMPLING's seed or the text if the same output comes back).
"""
import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'docs' / 'native-audio'
REFS = Path(__file__).resolve().parent / 'refs'
VOICES = ['SSB0011', 'SSB1365']  # button order: female first
MODEL = 'Qwen/Qwen3-TTS-12Hz-1.7B-Base'
# The audition's settings: temperature lowered from the card's 0.9, top-k
# from 50, to keep a lone syllable on script.
QWEN_SAMPLING = dict(temperature=0.7, subtalker_temperature=0.7, top_k=30)
SEED = 0
FINAL_PUNCT = '。！？.!?'
# Speech-band mono: small enough to commit a few hundred clips, and the
# button is for listening, not analysis.
BITRATE = '64k'
PAD_S = 0.15  # silence either side, so playback doesn't clip the onset
MAX_TOKEN = 40  # keep sentence file names readable


def items():
    proc = subprocess.run(['node', str(Path(__file__).with_name('native-audio-items.mjs'))],
                          capture_output=True, text=True, check=True)
    return json.loads(proc.stdout)


def key_for(item):
    digest = hashlib.sha1(item['hanzi'].encode('utf-8')).hexdigest()[:6]
    return f"{item['token'][:MAX_TOKEN]}-{digest}"


def on_script(text):
    """A full stop after any text without final punctuation, so a lone
    syllable is read as a complete utterance, not trailed off."""
    return text if text[-1] in FINAL_PUNCT else text + '。'


def write_mp3(audio, sr, path):
    import numpy as np
    import soundfile as sf
    pad = np.zeros(int(PAD_S * sr), dtype=np.float32)
    audio = np.concatenate([pad, np.asarray(audio, dtype=np.float32).reshape(-1), pad])
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix('.part.mp3')
    with tempfile.NamedTemporaryFile(suffix='.wav') as tmp:
        sf.write(tmp.name, audio, sr)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', tmp.name, '-ac', '1',
                        '-codec:a', 'libmp3lame', '-b:a', BITRATE, str(part)], check=True)
    part.rename(path)


def load_synth():
    import torch
    from qwen_tts import Qwen3TTSModel
    model = Qwen3TTSModel.from_pretrained(MODEL, device_map='mps', dtype=torch.float32)
    prompts = {v: model.create_voice_clone_prompt(ref_audio=str(REFS / f'{v}.wav'),
                                                  ref_text=(REFS / f'{v}.txt').read_text(encoding='utf-8').strip())
               for v in VOICES}

    def synth(text, voice):
        torch.manual_seed(SEED)
        wavs, sr = model.generate_voice_clone(text=on_script(text), language='Chinese',
                                              voice_clone_prompt=prompts[voice], **QWEN_SAMPLING)
        return wavs[0], sr
    return synth


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--force', action='store_true', help='re-synthesize every clip')
    ap.add_argument('--only', nargs='+', metavar='HANZI', help='re-synthesize just these texts')
    args = ap.parse_args()

    clips = {it['hanzi']: key_for(it) for it in items()}
    unknown = set(args.only or []) - set(clips)
    if unknown:
        sys.exit(f'not in any shipped list: {" ".join(sorted(unknown))}')

    def wanted(hanzi, path):
        if args.only:
            return hanzi in args.only
        return args.force or not path.exists()

    todo = [(h, v, OUT / v / f'{k}.mp3') for h, k in clips.items() for v in VOICES]
    todo = [t for t in todo if wanted(t[0], t[2])]
    if todo:
        synth = load_synth()
        t0 = time.time()
        for n, (hanzi, voice, path) in enumerate(todo, 1):
            write_mp3(*synth(hanzi, voice), path)
            print(f'{n}/{len(todo)} {voice} {hanzi} → {path.name} ({time.time() - t0:.0f}s)', flush=True)

    keep = {f'{k}.mp3' for k in clips.values()}
    pruned = 0
    for voice in VOICES:
        for path in (OUT / voice).glob('*.mp3'):
            if path.name not in keep:
                path.unlink()
                pruned += 1

    # Only texts voiced in every voice are listed: the apps show the button
    # for whatever is listed, so an interrupted build must not advertise a
    # clip that isn't there.
    done = {h: k for h, k in clips.items() if all((OUT / v / f'{k}.mp3').exists() for v in VOICES)}
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = {'voices': VOICES, 'clips': dict(sorted(done.items(), key=lambda kv: kv[1]))}
    (OUT / 'clips.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'{len(done)}/{len(clips)} texts voiced × {len(VOICES)} voices: {len(todo)} synthesized, {pruned} pruned')


if __name__ == '__main__':
    sys.exit(main())
