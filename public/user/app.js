import { api, localize } from '/shared/ui.js';
import { openMicrophone } from '/shared/audio.js';
import { speak } from '/shared/tts.js';
import { vibrate } from '/shared/vibrate.js';

const $ = id => document.getElementById(id);
const surface = $('speak');
const input = $('command');
const send = $('submit-turn');
const cancel = $('cancel-turn');
const biometric = $('biometric');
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
const passiveStates = ['AWAITING_GUARDIAN', 'COOLING'];
const pendingStates = ['DISAMBIGUATING', 'CONFIRMING', 'AWAITING_BIOMETRIC', ...passiveStates];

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
  const repeating = passiveStates.includes(result.state) && result.state === voiceState && lastResult?.speakText === result.speakText;
  sessionId = result.sessionId;
  voiceState = result.state;
  lastResult = result;
  await setLanguage(result.lang);
  show(result.ui.headline, result.ui.detail, !repeating, repeating ? '' : 'speaking');
  cancel.hidden = !pendingStates.includes(voiceState);
  biometric.hidden = !result.ui.showBiometricButton;
  document.body.classList.toggle('mock-biometric', !biometric.hidden);
  if (repeating) return;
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
  else {
    data.set(field, value);
    if (demo && $('quick-cooling').checked) data.set('quickCooling', 'true');
  }
  if (sessionId) data.set('sessionId', sessionId);
  return api('/voice/turn', { method: 'POST', data, lang });
}

async function afterSilence() {
  if (lastResult) return show(lastResult.ui.headline, lastResult.ui.detail);
  return report(t('could_not_hear'));
}

function voiceStatus(previousState, signal) {
  return api('/voice/status?' + new URLSearchParams({ sessionId, previousState }), { lang, signal });
}

function watchPending(observedTurn) {
  statusTimer = setTimeout(async () => {
    const previousState = voiceState;
    try {
      const result = await voiceStatus(previousState);
      if (busy || turnNumber !== observedTurn) return;
      if (result.state !== voiceState) await run(() => present(result));
      else watchPending(observedTurn);
    } catch {
      if (!busy && turnNumber === observedTurn) watchPending(observedTurn);
    }
  }, 2000);
}

async function waitForDecision(previousState, signal) {
  while (!signal.aborted) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    if (signal.aborted) break;
    const result = await voiceStatus(previousState, signal);
    if (result.state !== previousState) return { result };
  }
}

async function captureNext(microphone) {
  if (!passiveStates.includes(voiceState)) return { audio: await microphone.record() };
  const controller = new AbortController();
  const recording = microphone.record(controller.signal);
  try {
    return await Promise.race([recording.then(audio => ({ audio })), waitForDecision(voiceState, controller.signal)]);
  } finally {
    controller.abort();
    await recording.catch(() => {});
  }
}

function canCapture() {
  return !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.AudioContext &&
    window.AudioWorkletNode && window.OfflineAudioContext);
}

async function listen() {
  if (!window.isSecureContext) return report(t('microphone_secure'));
  if (!canCapture()) return report(t('microphone_unavailable'));
  const microphone = await openMicrophone().catch(() => null);
  if (!microphone) return report(t('microphone_unavailable'));
  try {
    await listenWithMic(microphone);
  } finally {
    await microphone.close();
  }
}

async function listenWithMic(microphone) {
  for (;;) {
    const passive = passiveStates.includes(voiceState);
    if (passive && lastResult) {
      show(lastResult.ui.headline, lastResult.ui.detail, false, 'listening');
    } else {
      show(t('listening'), t('listening_prompt'), false, 'listening');
      vibrate('listening');
    }
    const capture = await captureNext(microphone);
    if (capture.result) {
      await present(capture.result, microphone.playWav);
      if (!capture.result.expectsReply) return;
    } else if (capture.audio) {
      show(t('working'), '');
      try {
        const result = await sendTurn('audio', capture.audio);
        await present(result, microphone.playWav);
        if (!result.expectsReply) return;
      } catch (error) {
        if (error.error !== 'could_not_hear') throw error;
        await report(error.speakText || t('could_not_hear'));
      }
    } else if (!passive) {
      return afterSilence();
    }
  }
}

function controls(disabled) {
  surface.disabled = send.disabled = cancel.disabled = biometric.disabled = disabled;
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
    if (sessionId && pendingStates.includes(voiceState)) watchPending(turnNumber);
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
  }).finally(() => (biometric.hidden ? input : biometric).focus());
});

biometric.addEventListener('click', () => void run(async () => {
  const microphone = hasAudio && canCapture() ? await openMicrophone().catch(() => null) : null;
  try {
    const result = await api('/voice/biometric-mock', { method: 'POST', data: { sessionId }, lang });
    await present(result, microphone?.playWav);
    if (microphone && result.expectsReply) await listenWithMic(microphone);
  } finally {
    await microphone?.close();
  }
}));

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
