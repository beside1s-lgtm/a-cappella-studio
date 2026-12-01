import { useCallback } from 'react';
import { create } from 'zustand';
import { ko } from './ko';

/**
 * UI language. The English text is the message key; `ko.ts` maps it to
 * Korean (missing entries fall back to English). Placeholders use {name}.
 * The choice is a per-browser preference (localStorage), not project data.
 */

export type Lang = 'ko' | 'en';
export type TParams = Record<string, string | number>;
export type TFn = (key: string, params?: TParams) => string;

export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: 'ko', label: '한국어' },
  { id: 'en', label: 'English' },
];

const STORAGE_KEY = 'acs.lang';

function initialLang(): Lang {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'ko' || v === 'en') return v;
  } catch {
    /* storage blocked: use the default */
  }
  return 'ko';
}

export const useLang = create<{ lang: Lang; setLang: (lang: Lang) => void }>((set) => ({
  lang: initialLang(),
  setLang: (lang) => {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* not persisted */
    }
    document.documentElement.lang = lang;
    set({ lang });
  },
}));

document.documentElement.lang = useLang.getState().lang;

const missing = new Set<string>();

export function translate(lang: Lang, key: string, params?: TParams): string {
  let s = key;
  // Text that is already Korean (or any non-ASCII text, e.g. a voice name) passes through,
  // but a known key wins even when it holds non-ASCII punctuation such as '…'.
  if (lang === 'ko') {
    const hit = ko[key];
    if (hit !== undefined) s = hit;
    else if (import.meta.env.DEV && !/[^\x00-\x7f]/.test(key) && !missing.has(key)) {
      missing.add(key);
      console.warn('[i18n] missing ko:', key);
    }
  }
  return params ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : s;
}

/** For code outside React (stores, services): uses the current language. */
export const t: TFn = (key, params) => translate(useLang.getState().lang, key, params);

/** For components: re-renders when the language changes. */
export function useT(): TFn {
  const lang = useLang((s) => s.lang);
  return useCallback((key: string, params?: TParams) => translate(lang, key, params), [lang]);
}

if (import.meta.env.DEV) (window as unknown as { __i18nMissing: Set<string> }).__i18nMissing = missing;
