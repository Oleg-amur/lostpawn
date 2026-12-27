import { en } from './lang/en';
import { ru } from './lang/ru';
import { uk } from './lang/uk';
import { getItem, setItem } from './store';

/** Working title, in one place until the final name is picked. */
export const APP = 'Lost Pawn';

export type Messages = typeof en;
export const LANGS = { en: 'English', uk: 'Українська', ru: 'Русский' } as const;
export type Lang = keyof typeof LANGS;

const all: Record<Lang, Messages> = { en, ru, uk };

function detect(): Lang {
  const saved = getItem('lang');
  if (saved in LANGS) return saved as Lang;
  const wanted = typeof navigator === 'undefined' ? [] : (navigator.languages ?? []);
  return (wanted.map((l) => l.slice(0, 2)).find((l) => l in LANGS) as Lang) ?? 'en';
}

export let lang: Lang = detect();
/** Texts in the current language. Read it when drawing, never keep a copy. */
export let t: Messages = all[lang];

export function setLang(next: Lang) {
  lang = next;
  t = all[next];
  setItem('lang', next);
}

export const formatDate = (iso: string | undefined, options?: Intl.DateTimeFormatOptions): string => {
  const date = iso ? new Date(iso) : undefined;
  return date && !isNaN(+date) ? date.toLocaleDateString(lang, options) : '';
};
