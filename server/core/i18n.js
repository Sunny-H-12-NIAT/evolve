import { readFileSync } from 'node:fs';

export const languages = ['en', 'hi', 'te'];
export const locale = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN' };
export const dictionaries = Object.fromEntries(languages.map(lang => [
  lang, JSON.parse(readFileSync(new URL('../i18n/' + lang + '.json', import.meta.url), 'utf8')),
]));

export function translate(lang, key, values = {}) {
  const template = dictionaries[lang]?.[key] ?? dictionaries.en[key];
  if (typeof template !== 'string') throw new Error('Missing translation key ' + key);
  return template.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}
