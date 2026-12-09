/*
 * native-audio.js — the clips behind "Play native voice", shared by both
 * demos and by <tone-phrase-trainer>.
 *
 * scripts/tts/build_native_audio.py writes them to docs/native-audio/, with
 * clips.json mapping each text (exact hanzi) to a file name, one file per
 * voice. Looking clips up by hanzi at load time, rather than writing URLs
 * into the phrase modules, keeps the hand-authored phrases.js and the
 * generated curricula untouched, and lets a new curriculum get audio by
 * re-running the build alone. The experiment wrapper reads the same
 * clips.json server-side (practice/views.py), so the two stay in step.
 *
 * Several voices per text, deliberately: the button cycles through them
 * (nativeClip), because hearing a tone from more than one speaker helps a
 * learner hear the tone rather than one speaker's version of it.
 */

const BASE = new URL('../native-audio/', import.meta.url);
const NONE = { voices: [], clips: {} };
let manifest = null;

/**
 * Resolves to `hanzi → [url per voice]`, or null for a text with no clips.
 * A missing or unreadable clips.json means no audio rather than an error:
 * the button just stays hidden.
 */
export async function loadNativeAudio () {
  manifest ??= fetch(new URL('clips.json', BASE))
    .then(r => (r.ok ? r.json() : NONE))
    .catch(() => NONE);
  const { voices, clips } = await manifest;
  return hanzi => {
    const key = clips[hanzi];
    return key ? voices.map(v => new URL(`${v}/${key}.mp3`, BASE).href) : null;
  };
}

/** `phrases` with `nativeAudio` filled in where a clip exists; an authored one wins. */
export async function withNativeAudio (phrases) {
  const lookup = await loadNativeAudio();
  return phrases.map(p => {
    const urls = !p.nativeAudio && lookup(p.hanzi);
    return urls ? { ...p, nativeAudio: urls } : p;
  });
}

/**
 * The clip for the `turn`-th press (0-based) on one item: `nativeAudio` is a
 * URL or an array of them, and presses cycle through the array in order.
 */
export function nativeClip (nativeAudio, turn = 0) {
  const urls = [].concat(nativeAudio || []);
  return urls.length ? urls[turn % urls.length] : null;
}
