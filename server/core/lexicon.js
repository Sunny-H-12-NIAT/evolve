export function normalize(value) {
  return value.normalize('NFKD').toLowerCase()
    .replace(/([a-z])\p{M}+/gu, '$1')
    .replace(/[०-९]/g, digit => String(digit.codePointAt(0) - 0x966))
    .replace(/[౦-౯]/g, digit => String(digit.codePointAt(0) - 0xc66))
    .replace(/[\u200b-\u200d]/g, '')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/[^\p{L}\p{M}\d.\-₹, ]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export const words = value => normalize(value).match(/[\p{L}\p{M}\d]+/gu) ?? [];
const sets = {
  confirm: ['yes', 'confirm', 'go ahead', 'हाँ', 'हां', 'कर दो', 'haan', 'kar do', 'చేసేయ్', 'అవును', 'chesey', 'cheyyi', 'avunu'],
  cancel: ['no', 'cancel', 'stop', 'नहीं', 'रुको', 'nahi', 'ruko', 'వద్దు', 'ఆపు', 'vaddu', 'aapu'],
  freeze: ['not me', 'freeze', 'freeze wallet', 'मैं नहीं', 'फ्रीज़', 'main nahi', 'నేను కాదు', 'ఆపేయ్', 'nenu kaadu', 'aapey'],
  check_balance: ['balance', 'check balance', 'what is my balance', 'whats my balance', 'how much do i have', 'बैलेंस', 'बैलेंस बताओ', 'balance batao', 'బ్యాలెన్స్', 'బ్యాలెన్స్ ఎంత', 'balance entha', 'balance cheppu'],
  last_payments: ['last payments', 'last three payments', 'recent payments', 'पिछले भुगतान', 'pichle payments', 'గత చెల్లింపులు', 'last payments cheppu'],
  repeat: ['repeat', 'say again', 'फिर से बोलो', 'phir se bolo', 'మళ్ళీ చెప్పు', 'మళ్లీ చెప్పు', 'malli cheppu'],
  help: ['help', 'what can i say', 'मदद', 'madad', 'సహాయం', 'sahayam'],
};
const tokenSets = Object.fromEntries(Object.entries(sets).map(([key, values]) => [key, values.map(value => words(value).join(' '))]));

export function matchesPhrase(text, type, anywhere = false) {
  const value = words(text).join(' ').replace(/^please /, '').replace(/ please$/, '');
  return tokenSets[type].some(phrase => anywhere ? (' ' + value + ' ').includes(' ' + phrase + ' ') : value === phrase);
}

export function detectLang(text, hint) {
  if (/\p{Script=Telugu}/u.test(text) || /\b(kottu|pampu|rupayalu|nundi|vaddu|avunu|entha)\b/i.test(text)) return 'te';
  if (/\p{Script=Devanagari}/u.test(text) || /\b(bhejo|dijiye|rupaye|hazaar|haan|nahi|batao)\b/i.test(text)) return 'hi';
  if (/^(?:pay |send |check balance|what is|last payments|help$)/i.test(text) && !/\bki\b/i.test(text)) return 'en';
  return hint;
}

const english = ['zero','one','two','three','four','five','six','seven','eight','nine','ten',
  'eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const tens = ['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
const numberWords = new Map([
  ...english.map((word, index) => [word, index]), ...tens.map((word, index) => [word, (index + 2) * 10]),
  ...['ek एक okati ఒకటి', 'do दो rendu రెండు', 'teen तीन moodu మూడు', 'char chaar चार nalugu నాలుగు',
    'paanch पांच पाँच aidu ఐదు', 'chhe छह aaru ఆరు', 'saat सात edu ఏడు', 'aath आठ enimidi ఎనిమిది',
    'nau नौ tommidi తొమ్మిది', 'das दस padi పది'].flatMap((values, index) => values.split(' ').map(word => [word.normalize('NFKD'), index + 1])),
]);
const hundreds = new Set(['hundred', 'sau', 'सौ', 'vanda', 'వంద'].map(word => word.normalize('NFKD')));
const thousands = new Set(['thousand', 'hazaar', 'hazar', 'हज़ार', 'हजार', 'veyyi', 'వెయ్యి'].map(word => word.normalize('NFKD')));

export function parseAmount(input) {
  const numeric = input.trim().replace(/^₹\s*/, '');
  if (/^-?\d+(?:\.\d+)?$/.test(numeric) || /^-?\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d+)?$/.test(numeric)) {
    return Number(numeric.replaceAll(',', ''));
  }
  const parts = numeric.replace(/(?<=\p{L})-(?=\p{L})/gu, ' ').split(' ');
  let total = 0;
  let segment = 0;
  let last = 'start';
  for (const [index, word] of parts.entries()) {
    if (word === 'and' && ['hundred', 'thousand'].includes(last) && index < parts.length - 1) {
      last = 'join';
    } else if (numberWords.has(word)) {
      const value = numberWords.get(word);
      if (!['start', 'hundred', 'thousand', 'join'].includes(last) && !(last === 'tens' && value > 0 && value < 10)) return null;
      segment += value;
      last = value >= 20 ? 'tens' : 'single';
    } else if (hundreds.has(word) && segment < 10 && (segment > 0 || last === 'start' || last === 'thousand')) {
      segment = (segment || 1) * 100;
      last = 'hundred';
    } else if (thousands.has(word) && total === 0 && segment < 100 && (segment > 0 || last === 'start')) {
      total = (segment || 1) * 1000;
      segment = 0;
      last = 'thousand';
    } else {
      return null;
    }
  }
  return last !== 'start' && total + segment <= 99999 ? total + segment : null;
}

// Both scripts put corresponding consonants in the same positions from offset 0x15.
const consonants = [
  'k', 'kh', 'g', 'gh', 'ng', 'ch', 'chh', 'j', 'jh', 'ny',
  't', 'th', 'd', 'dh', 'n', 't', 'th', 'd', 'dh', 'n',
  'n', 'p', 'ph', 'b', 'bh', 'm', 'y', 'r', 'r', 'l',
  'l', 'l', 'v', 'sh', 'sh', 's', 'h',
];
const vowels = new Map([[4, 'a'], [5, 'a'], [6, 'a'], [7, 'i'], [8, 'i'], [9, 'u'], [10, 'u'],
  [11, 'ri'], [14, 'e'], [15, 'e'], [16, 'ai'], [18, 'o'], [19, 'o'], [20, 'au']]);
const signs = new Map([[0x3e, 'a'], [0x3f, 'i'], [0x40, 'i'], [0x41, 'u'], [0x42, 'u'], [0x43, 'ri'],
  [0x46, 'e'], [0x47, 'e'], [0x48, 'ai'], [0x4a, 'o'], [0x4b, 'o'], [0x4c, 'au']]);

export function romanName(value) {
  return words(value).map(word => {
    if (!/[\p{Script=Telugu}\p{Script=Devanagari}]/u.test(word)) return word;
    const chars = [...word];
    const parts = [];
    for (let i = 0; i < chars.length; i++) {
      const offset = chars[i].codePointAt(0) & 0x7f;
      const consonant = consonants[offset - 0x15];
      if (consonant) {
        const next = chars[i + 1]?.codePointAt(0) & 0x7f;
        const nextSign = signs.get(next);
        parts.push(consonant + (nextSign ?? (next === 0x4d || i === chars.length - 1 ? '' : 'a')));
        if (nextSign || next === 0x4d) i++;
      } else if (vowels.has(offset)) {
        parts.push(vowels.get(offset));
      } else if (offset === 2) {
        parts.push('n');
      }
    }
    return parts.join('');
  }).join(' ');
}

export const comparableName = value => romanName(value).replace(/([aiueo])\1+/g, '$1');

export function similarity(left, right) {
  const a = [...left];
  const b = [...right];
  if (!a.length || !b.length) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(a[i] !== b[j])));
    }
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}
