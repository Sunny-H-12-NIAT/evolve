import { api, localize } from '/shared/ui.js';
import { openMicrophone } from '/shared/audio.js';
import { speak } from '/shared/tts.js';

const $ = id => document.getElementById(id);
const app = await api('/app');
const lang = app.lang;
document.documentElement.lang = lang;
const t = localize(await api('/i18n/' + lang));
document.title = t('enroll_title') + ' · ' + t('brand');
document.body.hidden = false;

const target = 11;
const min = 5;
let count = 0;
let finished = false;
const record = $('record');
const hear = $('hear');
const finish = $('finish');

function render() {
  $('progress').textContent = t('enroll_progress', { count, target });
  const key = count < 8 ? 'enroll_wake' : ['enroll_line_1', 'enroll_line_2', 'enroll_line_3'][count - 8];
  $('phrase').textContent = t(finished ? 'enroll_done' : key ?? 'enroll_ready');
  record.disabled = finished || count >= target;
  hear.disabled = record.disabled;
  finish.disabled = finished || count < min;
}

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').dataset.error = String(error);
}

async function perform(action) {
  record.disabled = hear.disabled = finish.disabled = true;
  try {
    await action();
  } catch (error) {
    notice(error.speakText || t('unexpected'), true);
  } finally {
    render();
  }
}

record.addEventListener('click', () => void perform(async () => {
  if (!window.isSecureContext) return notice(t('microphone_secure'), true);
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode || !window.OfflineAudioContext) {
    return notice(t('microphone_unavailable'), true);
  }
  const mic = await openMicrophone().catch(() => null);
  if (!mic) return notice(t('microphone_unavailable'), true);
  let audio;
  try {
    notice(t('listening'));
    audio = await mic.record();
  } finally {
    await mic.close();
  }
  if (!audio) return notice(t('could_not_hear'), true);
  const data = new FormData();
  data.set('audio', audio, 'speaker.wav');
  count = (await api('/enroll/sample', { method: 'POST', data, lang })).count;
  notice(t('enroll_sample_saved'));
}));

hear.addEventListener('click', () => void perform(() => speak({ text: $('phrase').textContent, lang })));
finish.addEventListener('click', () => void perform(async () => {
  const result = await api('/enroll/finish', { method: 'POST', data: {}, lang });
  count = result.count;
  finished = true;
  notice(t('enroll_done'));
}));

try {
  const status = await api('/enroll/status', { lang });
  count = status.count;
  if (status.enrolled) notice(t('enroll_exists'));
  render();
  $('enrollment').hidden = false;
} catch (error) {
  notice(error.speakText || t('unexpected'), true);
}
