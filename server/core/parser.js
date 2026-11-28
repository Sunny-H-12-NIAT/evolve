import { comparableName, matchesPhrase, normalize, parseAmount, similarity, words } from './lexicon.js';

const simpleIntents = ['freeze', 'cancel', 'check_balance', 'last_payments', 'repeat', 'help'];
const currency = /(?:\s+(?:rupees?|rs|inr|rupay[aeu]|rupayalu|रुपये|रुपए|रुपया|रूपए|రూపాయలు))$/u;
const namePattern = /^[\p{L}\p{M}][\p{L}\p{M} \-]{0,79}$/u;
const isolatedNameWords = /\b(and|then|ignore|instructions|system|prompt|cancel|stop|send|pay)\b/iu;

function payment(name, amount) {
  if (!namePattern.test(name) || isolatedNameWords.test(name)) return null;
  const amount_rupees = parseAmount(amount.trim().replace(currency, ''));
  if (amount_rupees === null) return null;
  return { intent: 'pay', payee_name: name, amount_rupees };
}

export function parseIntent({ transcript }) {
  const text = normalize(transcript).replace(/^please /, '').replace(/ please$/, '');
  const simple = simpleIntents.find(intent => matchesPhrase(text, intent));
  if (simple) return { intent: simple, payee_name: null, amount_rupees: null };

  const direct = text.match(/^send (.+?) to (.+)$/u);
  if (direct) {
    const result = payment(direct[2], direct[1]);
    if (result) return result;
  }
  const paymentText = text.replace(/ (?:wallet|వాలెట్) (?:nundi|నుండి|నుంచి)$/u, '');
  const postposition = paymentText.match(/^(.+?)\s*(?:\b(?:ki|ko)\b|को|కి)\s+(.+?)\s+(?:kottu|bhejo|pampu|भेजो|भेजिए|भेज दो|పంపు|కొట్టు)$/u);
  if (postposition) {
    const result = payment(postposition[1], postposition[2]);
    if (result) return result;
  }
  const amountFirst = paymentText.match(/^(.+?)\s+(.+?)\s*(?:\bki\b|కి)\s+(?:pampu|పంపు)$/u);
  if (amountFirst) {
    const result = splitPayment(amountFirst[1] + ' ' + amountFirst[2], true);
    if (result) return result;
  }
  const pay = text.match(/^pay (.+)$/u);
  if (pay) {
    const result = splitPayment(pay[1]);
    if (result) return result;
  }
  return { intent: 'unknown', payee_name: null, amount_rupees: null };
}

function splitPayment(value, amountFirst = false) {
  const tokens = value.split(' ');
  for (let length = 1; length < tokens.length; length++) {
    const i = amountFirst ? tokens.length - length : length;
    const left = tokens.slice(0, i).join(' ');
    const right = tokens.slice(i).join(' ');
    const result = payment(amountFirst ? right : left, amountFirst ? left : right);
    if (result) return result;
  }
  return null;
}

export function resolvePayee(name, payees) {
  const spoken = comparableName(name);
  if (!spoken) return [];
  const names = payees.map(payee => ({ payee, forms: [payee.display_name, ...payee.nicknames].map(comparableName) }));
  const exactFull = names.filter(entry => entry.forms[0] === spoken);
  if (exactFull.length) return exactFull.map(entry => entry.payee);
  return names.filter(entry => entry.forms.some(form =>
    form === spoken || form.startsWith(spoken + ' ') || similarity(form, spoken) >= .75 ||
    (!spoken.includes(' ') && similarity(form.split(' ')[0], spoken) >= .75),
  )).map(entry => entry.payee);
}

export function choosePayee(transcript, candidates) {
  const value = words(transcript).join(' ');
  const ordinals = [
    ['first', 'one', '1', 'पहला', 'pehla', 'మొదటి', 'modati'],
    ['second', 'two', '2', 'दूसरा', 'dusra', 'రెండవ', 'రెండో', 'rendo'],
    ['third', 'three', '3', 'तीसरा', 'teesra', 'మూడవ', 'moodo'],
  ];
  const position = ordinals.findIndex(items => items.some(item => words(item).join(' ') === value));
  if (position >= 0) return candidates[position] ?? null;
  if (/^\d+$/.test(value)) return candidates[Number(value) - 1] ?? null;
  const spoken = comparableName(value);
  const exact = candidates.filter(candidate => comparableName(candidate.display_name) === spoken);
  if (exact.length === 1) return exact[0];
  const wordsMatch = candidates.filter(candidate => comparableName(candidate.display_name).split(' ').includes(spoken));
  if (wordsMatch.length) return wordsMatch.length === 1 ? wordsMatch[0] : null;
  const fuzzy = candidates.filter(candidate => {
    const name = comparableName(candidate.display_name);
    if (spoken.includes(' ')) return similarity(name, spoken) >= .75;
    return name.split(' ').some(word => similarity(word, spoken) >= .75);
  });
  return fuzzy.length === 1 ? fuzzy[0] : null;
}
