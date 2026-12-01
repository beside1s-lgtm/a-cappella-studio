import type { Pitch, SamulDynamic, Step, VoicePreset } from '../types/score';

/**
 * Samulnori strokes. A stroke is stored in NoteEvent.pitch as a code (like the
 * drum staff positions in lib/drums.ts): the MIDI number of the pitch picks
 * the stroke. Codes are unique across the four instruments, so a stroke can be
 * read without knowing the track.
 *
 * The syllables (gueum) are the usual oral names of the strokes. Small strokes
 * are written in a smaller font, as weak strokes or ornaments.
 */

export type SamulInstrument = 'kkwaenggwari' | 'jing' | 'janggu' | 'buk';

export const SAMUL_ORDER: SamulInstrument[] = ['kkwaenggwari', 'jing', 'janggu', 'buk'];

export function isSamulPreset(p: VoicePreset): p is SamulInstrument {
  return (SAMUL_ORDER as VoicePreset[]).includes(p);
}

/** Sound family used by the built-in synth (audio/samulVoice.ts). */
export type SamulSound = 'gaeng' | 'gaengShort' | 'gaengMute' | 'gaengDead' | 'jing' | 'gung' | 'tta' | 'buk' | 'bukRim' | 'none';

export interface Stroke {
  code: number;
  inst: SamulInstrument;
  /** Hangul syllable written in the cell. */
  syl: string;
  /** Number key of the stroke: 1, 2, 3 ... in the order of the instrument's strokes. */
  key: string;
  /** i18n key describing the stroke. */
  label: string;
  small?: boolean;
  /** General MIDI drum keys for MIDI export (empty: no sound). */
  gm: number[];
  /** Base loudness 0..1. */
  vel: number;
  sounds: SamulSound[];
  /** Traditional symbol written instead of the syllable (symbol notation). */
  sym: string;
  /** Symbol drawn smaller (light strokes). */
  symSmall?: boolean;
  /** Played as quick repeated hits for the whole length of the cell (a roll). */
  roll?: boolean;
}

const S = (
  code: number,
  inst: SamulInstrument,
  syl: string,
  key: string,
  label: string,
  gm: number[],
  vel: number,
  sounds: SamulSound[],
  small = false,
): Stroke => ({ code, inst, syl, key, label, gm, vel, sounds, sym: syl, ...(small ? { small } : {}) });

export const STROKES: Stroke[] = [
  // kkwaenggwari
  S(60, 'kkwaenggwari', '갱', '1', 'Open stroke', [67], 0.85, ['gaeng']), // 갱
  S(61, 'kkwaenggwari', '갠', '2', 'Short stroke', [67], 0.75, ['gaengShort']), // 갠
  S(62, 'kkwaenggwari', '갯', '3', 'Muted stroke', [68], 0.75, ['gaengMute']), // 갯
  S(63, 'kkwaenggwari', '개', '4', 'Light stroke', [67], 0.6, ['gaeng']), // 개
  S(64, 'kkwaenggwari', '개', '5', 'Light stroke (small)', [67], 0.45, ['gaengMute'], true), // 개 small
  S(65, 'kkwaenggwari', '듭', '6', 'Stopped stroke', [68], 0.55, ['gaengMute']), // 듭
  S(66, 'kkwaenggwari', '웃', '7', 'Stop (no sound)', [], 0, ['none']), // 웃
  S(67, 'kkwaenggwari', '지', '8', 'Grace stroke', [67], 0.4, ['gaengMute'], true), // 지
  S(68, 'kkwaenggwari', '딱', '9', 'Clamped stroke (no ring)', [68], 0.9, ['gaengDead']), // 딱
  { ...S(69, 'kkwaenggwari', '가르', 'R', 'Roll (continuous)', [67], 0.7, ['gaeng'], true), roll: true }, // 가르르
  // jing
  S(70, 'jing', '징', '1', 'Jing stroke', [52], 0.9, ['jing']), // 징
  // janggu
  S(72, 'janggu', '덩', '1', 'Both heads', [64, 37], 0.9, ['gung', 'tta']), // 덩
  S(73, 'janggu', '궁', '2', 'Gungpyeon (left head)', [64], 0.85, ['gung']), // 궁
  S(74, 'janggu', '따', '3', 'Chaepyeon (right head)', [37], 0.8, ['tta']), // 따
  S(75, 'janggu', '딱', '4', 'Strong chaepyeon', [37], 0.95, ['tta']), // 딱
  S(76, 'janggu', '더', '5', 'Light both heads', [64, 37], 0.6, ['gung', 'tta']), // 더
  S(77, 'janggu', '구', '6', 'Light gungpyeon', [64], 0.55, ['gung']), // 구
  S(78, 'janggu', '다', '7', 'Light chaepyeon', [37], 0.5, ['tta'], true), // 다
  S(79, 'janggu', '닥', '8', 'Chaepyeon accent', [37], 0.85, ['tta']), // 닥
  S(80, 'janggu', '기', '9', 'Grace stroke', [37], 0.4, ['tta'], true), // 기
  // buk
  S(84, 'buk', '둥', '1', 'Buk stroke', [35], 0.95, ['buk']), // 둥
  S(85, 'buk', '두', '2', 'Light buk stroke', [35], 0.55, ['buk'], true), // 두
  S(86, 'buk', '딱', '3', 'Rim stroke', [76], 0.8, ['bukRim']), // 딱
  S(87, 'buk', '웃', '4', 'Stop (no sound)', [], 0, ['none']), // 웃
];

/**
 * Symbol notation, after the usual practice-book signs:
 * kkwaenggwari open ○, stopped ●, light ㆍ, rest ∨, ji ×;
 * jing ◎; janggu deong Φ, gung ○, tta ㅣ (light strokes smaller);
 * buk dung ○, du ㆍ, rim ×, rest ∨.
 */
const SYMBOLS: Record<number, [string, boolean?]> = {
  60: ['○'], // gaeng: open, ringing
  61: ['●'], // gaen: stopped
  62: ['●'], // gaet: stopped
  63: ['ㆍ'], // gae: light
  64: ['ㆍ', true], // gae small
  65: ['ㆍ'], // deup: light stopped
  66: ['∨'], // ut: rest
  67: ['×'], // ji
  68: ['■'], // clamped, no ring
  69: ['○~'], // roll
  70: ['◎'], // jing
  72: ['Φ'], // deong: both heads
  73: ['○'], // gung: left head
  74: ['ㅣ'], // tta: right head
  75: ['ㅣ'], // ttak: strong right head
  76: ['Φ', true], // deo: light both heads
  77: ['○', true], // gu: light left head
  78: ['ㅣ', true], // da: light right head
  79: ['ㅣ'], // dak
  80: ['ㅣ', true], // gi: grace
  84: ['○'], // dung
  85: ['ㆍ'], // du: light
  86: ['×'], // ttak: rim
  87: ['∨'], // ut: rest
};
for (const s of STROKES) {
  const sym = SYMBOLS[s.code];
  if (sym) {
    s.sym = sym[0];
    if (sym[1]) s.symSmall = true;
  }
}

/** How strokes are written: Hangul syllables (gueum) or traditional symbols. */
export type SamulNotation = 'syllable' | 'symbol';

/** Text written for a stroke, and whether it is drawn small. */
export function strokeText(s: Stroke | undefined, notation: SamulNotation): { text: string; small: boolean } {
  if (!s) return { text: '?', small: false };
  return notation === 'symbol' ? { text: s.sym, small: !!s.symSmall } : { text: s.syl, small: !!s.small };
}

const BY_CODE = new Map(STROKES.map((s) => [s.code, s]));

export function strokeByCode(code: number): Stroke | undefined {
  return BY_CODE.get(code);
}

export function strokesFor(inst: SamulInstrument): Stroke[] {
  return STROKES.filter((s) => s.inst === inst);
}

export function strokeForKey(inst: SamulInstrument, key: string): Stroke | undefined {
  return STROKES.find((s) => s.inst === inst && s.key === key);
}

const NAMES: Step[] = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
const SHARP = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];

/** Stroke code -> stored pitch. */
export function codePitch(code: number): Pitch {
  return { step: NAMES[code % 12], octave: Math.floor(code / 12) - 1, alter: SHARP[code % 12] as 0 | 1 };
}

export const DYNAMIC_SYL: Record<SamulDynamic, string> = { dae: '대', jung: '중', so: '소' }; // 대 중 소
export const DYNAMIC_GAIN: Record<SamulDynamic, number> = { dae: 1, jung: 0.8, so: 0.6 };
export const DYNAMICS: SamulDynamic[] = ['dae', 'jung', 'so'];
