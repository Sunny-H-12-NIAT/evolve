import { api, localize } from '/shared/ui.js';
import { speakText } from '/shared/tts.js';
import { vibrate } from '/shared/vibrate.js';

const $ = id => document.getElementById(id);
const surface = $('speak');
const input = $('command');
const send = $('submit-turn');
const cancel = $('cancel-turn');
const dictionaries = new Map();
let lang;
let t;
let sessionId;
let busy = false;
let demo;
let voiceState = 'IDLE';

async function setLanguage(next) {
  if (t && next === lang) return;
  const dictionary = dictionaries.get(next) ?? await api('/i18n/' + next);
  dictionaries.set(next, dictionary);
  lang = next;
  document.documentElement.lang = lang;
  t = localize(dictionary);
  document.title = t('owner_nav') + ' · ' + t('brand');
}

function show(heading, detail, announce = false) {
  $('voice-heading').textContent = heading;
  $('voice-detail').textContent = detail;
  if (announce) $('voice-live').textContent = detail;
}

async function report(detail) {
  show(t('state_IDLE'), detail, true);
  vibrate('error');
  await speakText(detail, lang);
}

async function present(result) {
  sessionId = result.sessionId;
  voiceState = result.state;
  await setLanguage(result.lang);
  show(result.ui.headline, result.ui.detail, true);
  cancel.hidden = !['DISAMBIGUATING', 'CONFIRMING'].includes(voiceState);
  if (voiceState === 'DONE') vibrate('success');
  else if (voiceState === 'CANCELLED' || voiceState === 'LOCKED') vibrate('error');
  await speakText(result.speakText, lang);
}

function controls(disabled) {
  surface.disabled = send.disabled = cancel.disabled = disabled;
}

async function run(action) {
  if (busy) return;
  busy = true;
  controls(true);
  try {
    await action();
  } catch (error) {
    await report(error.speakText || t('unexpected'));
  } finally {
    busy = false;
    controls(false);
  }
}

surface.addEventListener('click', () => {
  const message = t(demo ? 'text_mode_start' : 'text_mode_hint');
  show(t('tap_speak'), message, true);
  if (demo) input.focus();
  window.speechSynthesis?.cancel();
  void speakText(message, lang);
});

$('text-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  void run(async () => {
    show(t('working'), text);
    const data = new FormData();
    data.set('text', text);
    if (sessionId) data.set('sessionId', sessionId);
    const result = await api('/voice/turn', { method: 'POST', data, lang });
    input.value = '';
    await present(result);
  }).finally(() => input.focus());
});

cancel.addEventListener('click', () => {
  if (!sessionId) return;
  void run(async () => present(await api('/voice/cancel', { method: 'POST', data: { sessionId }, lang })));
});

const app = await api('/app');
await setLanguage(app.lang);
demo = app.demo && app.stt === 'mock' && new URLSearchParams(location.search).get('demo') === '1';
document.body.classList.toggle('demo', demo);
$('rehearsal').hidden = !demo;
document.body.hidden = false;
