import { api, localize } from '/shared/ui.js';
import { openMicrophone } from '/shared/audio.js';
import { speak } from '/shared/tts.js';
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
let hasAudio;
let voiceState = 'IDLE';
let lastResult;
let statusTimer;
let turnNumber = 0;
const pendingStates = ['DISAMBIGUATING', 'CONFIRMING'];

async function setLanguage(next) {
  if (t && next === lang) return;
  const dictionary = dictionaries.get(next) ?? await api('/i18n/' + next);
  dictionaries.set(next, dictionary);
  lang = next;
  document.documentElement.lang = lang;
  t = localize(dictionary);
  document.title = t('owner_nav') + ' · ' + t('brand');
}

function show(heading, detail, announce = false, mode = '') {
  $('voice-heading').textContent = heading;
  $('voice-detail').textContent = detail;
  surface.dataset.mode = mode;
  $('voice-phase').hidden = mode !== 'speaking';
  if (announce) $('voice-live').textContent = detail;
}

async function report(detail) {
  show(t('state_IDLE'), detail, true, 'speaking');
  vibrate('error');
  await playReply({ text: detail, lang });
}

async function present(result, playAudio) {
  sessionId = result.sessionId;
  voiceState = result.state;
  lastResult = result;
  await setLanguage(result.lang);
  show(result.ui.headline, result.ui.detail, true, 'speaking');
  cancel.hidden = !pendingStates.includes(voiceState);
  if (voiceState === 'DONE') vibrate('success');
  else if (voiceState === 'CANCELLED' || voiceState === 'LOCKED') vibrate('error');
  await playReply({ text: result.speakText, audio: result.speakAudio, lang, playAudio });
}

async function playReply(reply) {
  try {
    await speak(reply);
  } finally {
    surface.dataset.mode = '';
    $('voice-phase').hidden = true;
  }
}

function sendTurn(field, value) {
  const data = new FormData();
  if (field === 'audio') data.set(field, value, 'turn.wav');
  else data.set(field, value);
  if (sessionId) data.set('sessionId', sessionId);
  return api('/voice/turn', { method: 'POST', data, lang });
}

async function afterSilence() {
  if (sessionId && pendingStates.includes(voiceState)) watchPending(turnNumber);
  if (lastResult) return show(lastResult.ui.headline, lastResult.ui.detail);
  return report(t('could_not_hear'));
}

function watchPending(observedTurn) {
  statusTimer = setTimeout(async () => {
    try {
      const result = await api('/voice/status?' + new URLSearchParams({ sessionId }), { lang });
      if (busy || turnNumber !== observedTurn) return;
      if (result.state !== voiceState) await run(() => present(result));
      else watchPending(observedTurn);
    } catch {
      // A new turn can still retrieve the current state if status is temporarily unavailable.
    }
  }, 2000);
}

async function listen() {
  if (!window.isSecureContext) return report(t('microphone_secure'));
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode || !window.OfflineAudioContext) {
    return report(t('microphone_unavailable'));
  }
  const microphone = await openMicrophone().catch(() => null);
  if (!microphone) return report(t('microphone_unavailable'));
  try {
    let expectsReply;
    do {
      show(t('listening'), t('listening_prompt'), false, 'listening');
      vibrate('listening');
      const audio = await microphone.record();
      if (!audio) return await afterSilence();
      show(t('working'), '');
      try {
        const result = await sendTurn('audio', audio);
        await present(result, microphone.playWav);
        expectsReply = result.expectsReply;
      } catch (error) {
        if (error.error !== 'could_not_hear') throw error;
        await report(error.speakText || t('could_not_hear'));
        expectsReply = true;
      }
    } while (expectsReply);
  } finally {
    await microphone.close();
  }
}

function controls(disabled) {
  surface.disabled = send.disabled = cancel.disabled = disabled;
}

async function run(action) {
  if (busy) return;
  clearTimeout(statusTimer);
  turnNumber++;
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
  if (hasAudio) {
    void run(listen);
    return;
  }
  const message = t(demo ? 'text_mode_start' : 'text_mode_hint');
  show(t('tap_speak'), message, true);
  if (demo) input.focus();
  window.speechSynthesis?.cancel();
  void speak({ text: message, lang });
});

$('text-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  void run(async () => {
    show(t('working'), text);
    const result = await sendTurn('text', text);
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
hasAudio = app.stt === 'sarvam';
demo = app.demo && app.stt === 'mock' && new URLSearchParams(location.search).get('demo') === '1';
document.body.classList.toggle('demo', demo);
$('rehearsal').hidden = !demo;
document.body.hidden = false;
