import { randomInt } from 'node:crypto';
import { comparableName, matchesPhrase, similarity, words } from './lexicon.js';

const banks = {
  en: ['mango', 'river', 'lotus', 'silver', 'sandal', 'morning', 'garden', 'ocean'],
  hi: ['कमल', 'बादल', 'सूरज', 'चाँदी', 'आम', 'झरना', 'सागर', 'पवन'],
  te: ['కమలం', 'వెండి', 'మామిడి', 'సముద్రం', 'తోట', 'నది', 'మేఘం', 'వెలుగు'],
};

export function newChallenge(lang, retries = 0) {
  const bank = banks[lang];
  const first = randomInt(bank.length);
  const offset = randomInt(1, bank.length);
  return { words: [bank[first], bank[(first + offset) % bank.length]], retries };
}

export function matchesChallenge(text, challenge) {
  if (!matchesPhrase(text, 'confirm', true)) return false;
  const spoken = words(text).map(comparableName);
  const [first, second] = challenge.words.map(comparableName);
  return spoken.some((word, index) => similarity(word, first) >= .7 &&
    spoken.some((other, otherIndex) => index !== otherIndex && similarity(other, second) >= .7));
}
