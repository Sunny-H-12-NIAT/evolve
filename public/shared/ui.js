export const locale = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN' };

export async function api(path, { method = 'GET', data, lang = 'en', signal } = {}) {
  const headers = { 'Accept-Language': locale[lang] };
  if (data !== undefined && !(data instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api' + path, {
    method, headers, signal, body: headers['Content-Type'] ? JSON.stringify(data) : data,
  });
  if (response.status === 204) return null;
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.speakText), body, { status: response.status });
  return body;
}

export function localize(dictionary) {
  const t = (key, values = {}) => (dictionary[key] ?? '').replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  return t;
}

export function rupees(paise, lang = 'en') {
  return new Intl.NumberFormat(locale[lang], { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);
}
