import { api, localize } from '/shared/ui.js';
import { openMicrophone } from '/shared/audio.js';
import { BrowserRecognition, recognizeInBrowser } from '/shared/browser-recognition.js';
import { speak } from '/shared/tts.js';
import { vibrate } from '/shared/vibrate.js';
import { createOrb } from './orb.js';

const $ = id => document.getElementById(id);
const surface = $('speak');
const card = $('voice-card');
const micControl = $('mic-control');
const input = $('command');
const send = $('submit-turn');
const cancel = $('cancel-turn');
const repeat = $('repeat-turn');
const biometric = $('biometric');
const orb = createOrb($('voice-orb'));
const dictionaries = new Map();
const passiveStates = ['AWAITING_GUARDIAN', 'COOLING'];
const pendingStates = ['DISAMBIGUATING', 'CONFIRMING', 'AWAITING_BIOMETRIC', ...passiveStates];
let lang;
let t;
let sessionId;
let busy = false;
let demo;
let voiceProvider;
let voiceState = 'IDLE';
let lastResult;
let statusTimer;
let turnNumber = 0;
let voiceController;
let mode = 'idle';

async function setLanguage(next) {
  if (t && next === lang) return;
  const dictionary = dictionaries.get(next) ?? await api('/i18n/' + next);
  dictionaries.set(next, dictionary);
  lang = next;
  document.documentElement.lang = lang;
  t = localize(dictionary);
  document.title = t('owner_nav') + ' · ' + t('brand');
  $('speech-mode').textContent = t('browser_voice_note');
}

function renderControls() {
  const armed = !!voiceController && !voiceController.signal.aborted;
  surface.disabled = micControl.disabled = busy && !armed;
  surface.setAttribute('aria-pressed', String(armed));
  micControl.setAttribute('aria-pressed', String(armed));
  const action = t(armed ? 'stop_listening' : voiceProvider ? 'start_listening' : 'open_commands');
  surface.setAttribute('aria-label', action);
  $('mic-label').textContent = action;
  $('mic-status').textContent = t(mode === 'listening' ? 'mic_on' : mode === 'opening' ? 'mic_opening' : armed ? 'mic_paused' : 'mic_off');
  send.disabled = cancel.disabled = biometric.disabled = busy;
  repeat.disabled = busy || !lastResult;
  card.dataset.mode = mode;
}

function setMode(next) {
  mode = next;
  orb.setMode(mode);
  $('voice-phase').hidden = mode !== 'speaking';
  renderControls();
}

function show(heading, detail, announce = false, phase = 'idle') {
  $('voice-heading').textContent = heading;
  $('voice-detail').textContent = detail;
  if (announce) $('voice-live').textContent = detail;
  setMode(phase);
}

async function playReply(reply) {
  try { await speak(reply); }
  finally { setMode('idle'); }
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
  show(result.ui.headline, result.ui.detail, !repeating, repeating ? 'idle' : 'speaking');
  cancel.hidden = !pendingStates.includes(voiceState);
  biometric.hidden = !result.ui.showBiometricButton;
  document.body.classList.toggle('mock-biometric', !biometric.hidden);
  if (repeating) return;
  if (voiceState === 'DONE') vibrate('success');
  else if (voiceState === 'CANCELLED' || voiceState === 'LOCKED') vibrate('error');
  await playReply({ text: result.speakText, audio: result.speakAudio, lang, playAudio });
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
    } catch (error) {
      if (busy || turnNumber !== observedTurn) return;
      if (error.status === 404) {
        sessionId = undefined;
        voiceState = 'IDLE';
        return run(() => report(t('session_ended')));
      }
      watchPending(observedTurn);
    }
  }, 2000);
}

function untilPoll(signal) {
  return new Promise(resolve => {
    const id = setTimeout(finish, 2000);
    function finish() {
      clearTimeout(id);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function waitForDecision(previousState, signal) {
  while (!signal.aborted) {
    await untilPoll(signal);
    if (signal.aborted) return {};
    const result = await voiceStatus(previousState, signal);
    if (result.state !== previousState) return { result };
  }
  return {};
}

async function captureNext(record, sessionSignal) {
  if (!pendingStates.includes(voiceState)) return { input: await record(sessionSignal) };
  const controller = new AbortController();
  const abort = () => controller.abort();
  sessionSignal.addEventListener('abort', abort, { once: true });
  const recording = record(controller.signal);
  try {
    return await Promise.race([recording.then(value => ({ input: value })), waitForDecision(voiceState, controller.signal)]);
  } catch (error) {
    if (!sessionSignal.aborted) throw error;
    return {};
  } finally {
    abort();
    sessionSignal.removeEventListener('abort', abort);
    await recording.catch(() => {});
  }
}

function canCapture() {
  return !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.AudioContext &&
    window.AudioWorkletNode && window.OfflineAudioContext);
}

function stopListening() {
  if (!voiceController || voiceController.signal.aborted) return;
  voiceController.abort();
  if (mode === 'listening' || mode === 'opening') restoreScreen();
  else renderControls();
  $('voice-live').textContent = t('mic_off');
}

function restoreScreen() {
  if (lastResult) show(lastResult.ui.headline, lastResult.ui.detail);
  else show(t('tap_speak'), t('voice_intro'));
}

async function listen(record, field, playAudio, signal) {
  while (!signal.aborted && !['LOCKED', 'AWAITING_BIOMETRIC'].includes(voiceState)) {
    const passive = passiveStates.includes(voiceState);
    if (passive && lastResult) show(lastResult.ui.headline, lastResult.ui.detail, false, 'listening');
    else {
      if (mode !== 'listening') vibrate('listening');
      show(t('listening'), t('listening_prompt'), false, 'listening');
    }
    const captured = await captureNext(record, signal);
    if (signal.aborted) return;
    if (captured.result) {
      await present(captured.result, playAudio);
    } else if (captured.input) {
      show(t('working'), t('working_detail'), false, 'processing');
      try {
        const result = await sendTurn(field, captured.input);
        await present(result, playAudio);
      } catch (error) {
        if (error.error !== 'could_not_hear') throw error;
        await report(error.speakText || t('could_not_hear'));
      }
    }
  }
}

async function useVoice(signal, afterOpen) {
  if (voiceProvider === 'browser') {
    if (afterOpen) await afterOpen();
    await listen(captureSignal => recognizeInBrowser(lang, captureSignal), 'text', undefined, signal);
    return;
  }
  if (!canCapture()) {
    if (afterOpen) await afterOpen();
    await report(t(window.isSecureContext ? 'microphone_unavailable' : 'microphone_secure'));
    return;
  }
  let microphone;
  try {
    microphone = await openMicrophone();
  } catch {
    if (afterOpen) await afterOpen();
    if (!signal.aborted) await report(t('microphone_unavailable'));
    return;
  }
  try {
    if (afterOpen) await afterOpen(microphone.playWav);
    if (!signal.aborted) await listen(microphone.record, 'audio', microphone.playWav, signal);
  } finally {
    await microphone.close();
  }
}

async function run(action) {
  if (busy) return;
  clearTimeout(statusTimer);
  turnNumber++;
  busy = true;
  renderControls();
  try {
    await action();
  } catch (error) {
    await report(error.speakText || t('unexpected'));
  } finally {
    busy = false;
    renderControls();
    if (sessionId && pendingStates.includes(voiceState)) watchPending(turnNumber);
    if (!biometric.hidden) biometric.focus();
  }
}

function startVoice(afterOpen) {
  if (busy) return;
  const controller = new AbortController();
  voiceController = controller;
  if (voiceState === 'LOCKED') voiceState = 'IDLE';
  void run(async () => {
    setMode('opening');
    try {
      await useVoice(controller.signal, afterOpen);
      if (mode === 'listening' || mode === 'opening') restoreScreen();
    } catch (error) {
      if (voiceProvider === 'browser' && ['not-allowed', 'service-not-allowed', 'network', 'audio-capture'].includes(error.message)) {
        await report(t('browser_voice_failed'));
      } else {
        throw error;
      }
    } finally {
      voiceController = undefined;
      setMode('idle');
    }
  });
}

function toggleMic() {
  if (voiceController && !voiceController.signal.aborted) return stopListening();
  if (busy) return;
  if (voiceProvider && biometric.hidden) return startVoice();
  if (!biometric.hidden) return biometric.focus();
  show(t('tap_speak'), t(demo ? 'text_mode_start' : 'text_mode_hint'), true);
  if (demo) input.focus();
}

surface.addEventListener('click', toggleMic);
micControl.addEventListener('click', toggleMic);
document.addEventListener('keydown', event => { if (event.key === 'Escape') stopListening(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopListening(); });
window.addEventListener('pagehide', stopListening);

$('command-chips').addEventListener('click', event => {
  const choice = event.target.closest('[data-command]');
  if (!choice) return;
  input.value = t(choice.dataset.command);
  for (const chip of $('command-chips').querySelectorAll('button')) chip.setAttribute('aria-pressed', String(chip === choice));
  input.focus();
});
input.addEventListener('input', () => {
  for (const chip of $('command-chips').querySelectorAll('button')) chip.setAttribute('aria-pressed', 'false');
});

$('text-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  void run(async () => {
    show(t('working'), text, false, 'processing');
    const result = await sendTurn('text', text);
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await present(result);
  }).finally(() => { if (biometric.hidden) input.focus(); });
});

biometric.addEventListener('click', () => {
  const submit = async playAudio => {
    const result = await api('/voice/biometric-mock', { method: 'POST', data: { sessionId }, lang });
    await present(result, playAudio);
  };
  if (voiceProvider === 'sarvam') startVoice(submit);
  else void run(() => submit());
});

cancel.addEventListener('click', () => {
  if (!sessionId) return;
  void run(async () => present(await api('/voice/cancel', { method: 'POST', data: { sessionId }, lang })));
});
repeat.addEventListener('click', () => {
  if (!lastResult) return;
  void run(async () => {
    show(lastResult.ui.headline, lastResult.ui.detail, true, 'speaking');
    await playReply({ text: lastResult.speakText, audio: lastResult.speakAudio, lang });
  });
});

const app = await api('/app');
demo = app.demo && app.stt === 'mock' && new URLSearchParams(location.search).get('demo') === '1';
voiceProvider = app.stt === 'sarvam' ? 'sarvam' : demo && app.browserVoice && BrowserRecognition ? 'browser' : null;
await setLanguage(app.lang);
$('rehearsal').hidden = !demo;
$('speech-mode').hidden = voiceProvider !== 'browser';
document.body.hidden = false;
renderControls();
