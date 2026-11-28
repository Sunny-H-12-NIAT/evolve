import { detectLang } from '../../core/lexicon.js';

export async function transcribeMock({ text, languageHint }) {
  if (!text?.trim()) return { text: '', lang: languageHint };
  return { text: text.trim(), lang: detectLang(text, languageHint) };
}
