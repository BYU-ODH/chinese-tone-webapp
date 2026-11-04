/*
 * pinyin-segment.mjs — categorize ToneAudio-style recording filenames by
 * syllable count (single word / double word / phrase), and build a manifest
 * of the corpus for evaluate-toneaudio.mjs.
 *
 * Filenames encode pinyin + tone digits, but are otherwise messy real-world
 * data: take-index suffixes, "-slow"/"-fast-casual"/"-faster" speech-rate
 * tags, free-text descriptions, "(N)" citation-vs-surface tone annotations,
 * spaces, punctuation, mixed case. Neutral-tone syllables carry no digit
 * (ba4ba = ba4 + ba, two syllables), so syllable count comes from greedy
 * longest-match segmentation against the canonical pinyin inventory, not
 * from counting digits.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const PINYIN = new Set(`
a o e ai ei ao ou an en ang eng er
ba bo bai bei bao ban ben bang beng bi bie biao bian bin bing bu
pa po pai pei pao pou pan pen pang peng pi pie piao pian pin ping pu
ma mo me mai mei mao mou man men mang meng mi mie miao miu mian min ming mu
fa fo fei fou fan fen fang feng fu
da de dai dei dao dou dan den dang deng dong di die diao diu dian ding du duo dui duan dun
ta te tai tei tao tou tan tang teng tong ti tie tiao tian ting tu tuo tui tuan tun
na ne nai nei nao nou nan nen nang neng nong ni nie niao niu nian nin niang ning nu nuo nuan nv nve
la le lai lei lao lou lan lang leng long li lia lie liao liu lian lin liang ling lu luo luan lun lv lve lo
ga ge gai gei gao gou gan gen gang geng gong gu gua guo guai gui guan gun guang
ka ke kai kei kao kou kan ken kang keng kong ku kua kuo kuai kui kuan kun kuang
ha he hai hei hao hou han hen hang heng hong hu hua huo huai hui huan hun huang
ji jia jie jiao jiu jian jin jiang jing jiong ju jue juan jun
qi qia qie qiao qiu qian qin qiang qing qiong qu que quan qun
xi xia xie xiao xiu xian xin xiang xing xiong xu xue xuan xun
zha zhe zhi zhai zhei zhao zhou zhan zhen zhang zheng zhong zhu zhua zhuo zhuai zhui zhuan zhun zhuang
cha che chi chai chao chou chan chen chang cheng chong chu chua chuo chuai chui chuan chun chuang
sha she shi shai shei shao shou shan shen shang sheng shu shua shuo shuai shui shuan shun shuang
re ri rao rou ran ren rang reng rong ru rua ruo rui ruan run
za ze zi zai zei zao zou zan zen zang zeng zong zu zuo zui zuan zun
ca ce ci cai cao cou can cen cang ceng cong cu cuo cui cuan cun
sa se si sai sao sou san sen sang seng song su suo sui suan sun
ya ye yao you yan yin yang ying yong yi yu yue yuan yun yo
wa wo wai wei wan wen wang weng wu
`.trim().split(/\s+/));
const MAXLEN = 6; // longest pinyin syllable (e.g. 'zhuang')

/*
 * Cut a filename down to its bare pinyin+tone token.
 *   ba1-01.mp3 -> ba1        bei3jing1-04-faster-casual.mp3 -> bei3jing1
 *   nv3-fast-03.m4a -> nv3   (rate tag before the take index)
 *   ni2(3)hao3.mp3 -> ni2hao3   (citation-tone annotation stripped)
 *   dian4X2hua4-03-fast.m4a -> dian4hua4   (deliberate-error annotation
 *                                            stripped — see parseMispronunciations)
 */
export function parseToken (fname) {
  // NFC first: macOS hands back decomposed names (u + combining caron), which
  // the ü→v rule would otherwise miss.
  let s = stripAudioExt(fname).normalize('NFC').toLowerCase();
  s = s.replace(/[ǚǔǘǜü]/g, 'v');
  // Cut at the first separator-delimited 1-2 digit run (take index) and
  // everything after it (speech-rate / description tail).
  const cut = s.search(/[-_ ]\d{1,2}(?=$|[-_ ])|[-_ ](slow|fast)/);
  let token = cut >= 0 ? s.slice(0, cut) : s;
  token = token.replace(/\(\d\)/g, ''); // "(3)" citation-tone annotations
  token = token.replace(MISPRONOUNCED, '$1');
  return token;
}

export const AUDIO_EXT = /\.(mp3|m4a|wav)$/i;
const stripAudioExt = fname => fname.replace(AUDIO_EXT, '');

/*
 * Deliberately wrong recordings (TongTong drop, 2026-11): "<asked>X<said>"
 * after a syllable's tone digit, either case. dian4X2hua4 asked for dian4 and
 * got dian2; 3X1 is a first tone where a third was asked for. Neutral tone is
 * written 0 in that drop (mei0X2), so 0 is allowed on both sides.
 */
const MISPRONOUNCED = /([0-5])x[0-5]/g;

/**
 * Per tone digit in the filename (0 = neutral included): the tone asked for
 * and the tone actually said. Equal everywhere unless the take is a
 * deliberate error.
 */
export function parseMispronunciations (fname) {
  let s = stripAudioExt(fname).normalize('NFC').toLowerCase().replace(/[ǚǔǘǜü]/g, 'v');
  const cut = s.search(/[-_ ]\d{1,2}(?=$|[-_ ])|[-_ ](slow|fast)/);
  if (cut >= 0) s = s.slice(0, cut);
  s = s.replace(/\(\d\)/g, '');
  return [...s.matchAll(/([0-5])(?:x([0-5]))?/g)]
    .map(m => ({ asked: +m[1], said: m[2] !== undefined ? +m[2] : +m[1] }));
}

export function toneDigits (token) {
  return (token.match(/[1-5]/g) || []).map(Number);
}

export function countSyllables (token) {
  const letters = token.replace(/[^a-z]/g, '');
  let i = 0, n = 0, guessed = 0;
  while (i < letters.length) {
    let matched = 0;
    for (let L = Math.min(MAXLEN, letters.length - i); L >= 1; L--) {
      if (PINYIN.has(letters.slice(i, i + L))) { matched = L; break; }
    }
    if (matched) { i += matched; n++; } else { i += 1; guessed++; n++; }
  }
  return { n, guessed };
}

export function categoryFor (nSyl) {
  if (nSyl <= 1) return 'single';
  if (nSyl === 2) return 'double';
  return 'phrase';
}

function speakerOf (root, path) {
  const rel = path.slice(root.length + 1);
  const top = rel.split('/')[0];
  return top.replace(/\s+Recording$/i, '');
}

// Folder names arrive as "Noisy", "noisy", "quiet " — and some sections
// (TongTong 6–8) have no condition folder at all.
function conditionOf (path) {
  for (const seg of path.split('/')) {
    if (/^noisy$/i.test(seg.trim())) return 'Noisy';
    if (/^quiet$/i.test(seg.trim())) return 'Quiet';
  }
  return 'Unlabeled';
}

function walk (dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (AUDIO_EXT.test(e)) out.push(p);
  }
  return out;
}

/**
 * Build the corpus manifest: one entry per clip, with syllable-count category,
 * expected tones, and speaker/condition inferred from the directory layout.
 *
 * `tones` is what was SAID (ground truth for tone identification);
 * `askedTones` is what the take was recorded against (what the app would ask
 * for). They differ only on deliberate-error takes, flagged `mispronounced`.
 * Both list tones 1–5 only, like toneDigits; a neutral syllable said with a
 * full tone (mei0X2) therefore lengthens `tones` but not `askedTones`.
 */
export function buildManifest (root) {
  // A name with no tone digit glued to pinyin carries no label ("New
  // Recording 101.m4a", TongTong's noisy takes) — there is nothing to score
  // it against, so it is left out rather than guessed.
  const files = walk(root).sort()
    .filter(path => /[a-zv][0-5]/.test(parseToken(path.split('/').pop())));
  return files.map(path => {
    const fname = path.split('/').pop();
    const token = parseToken(fname);
    const { n } = countSyllables(token);
    const digits = parseMispronunciations(fname);
    const full = t => t >= 1 && t <= 5;
    return {
      path, token, nSyl: n, cat: categoryFor(n),
      tones: digits.map(d => d.said).filter(full),
      askedTones: digits.map(d => d.asked).filter(full),
      mispronounced: digits.some(d => d.asked !== d.said),
      // Per tone digit, neutral (0) included — the full asked/said picture
      // when the filename writes neutral tone as 0 (one digit per syllable).
      digits,
      speaker: speakerOf(root, path), condition: conditionOf(path)
    };
  });
}
