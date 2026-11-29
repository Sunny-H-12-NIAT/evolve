import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const english = JSON.parse(await readFile(new URL('../i18n/en.json', import.meta.url), 'utf8'));
let recordings;
let replies;

globalThis.window = Object.assign(new EventTarget(), {
  SpeechRecognition: class {
    start() { recordings.push(this); }
    abort() {}
  },
  speechSynthesis: {
    getVoices: () => [],
    speak: reply => replies.push(reply),
  },
});
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) { this.text = text; }
};
globalThis.location = { search: '?demo=1' };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

class Element extends EventTarget {
  attributes = new Map();
  classList = { toggle() {} };
  dataset = {};
  setAttribute(name, value) { this.attributes.set(name, value); }
  getContext() { return null; }
  focus() {}
}

function reply(state, speakText) {
  return {
    state, sessionId: 'demo-session', lang: 'en', speakText,
    ui: { headline: state, detail: speakText, showBiometricButton: state === 'AWAITING_BIOMETRIC' },
  };
}

async function waitFor(check, message) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (check()) return;
    await setImmediate();
  }
  assert.fail(message);
}

async function reachBiometric(t, name) {
  recordings = [];
  replies = [];
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: element, querySelectorAll: () => [], body: new Element(), documentElement: {},
  });
  globalThis.fetch = async url => {
    if (url === '/api/app') return Response.json({ lang: 'en', demo: true, stt: 'mock', browserVoice: true });
    if (url === '/api/i18n/en') return Response.json(english);
    if (url === '/api/voice/turn') return Response.json(reply('AWAITING_BIOMETRIC', 'Touch the large button.'));
    if (url === '/api/voice/biometric-mock') return Response.json(reply('DONE', 'Mock payment complete.'));
    if (url.startsWith('/api/voice/status?')) return Response.json(reply('CANCELLED', 'The payment expired.'));
    throw new Error('Unexpected request ' + url);
  };
  const stop = () => document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  t.after(() => {
    stop();
    for (const reply of replies) reply.onend();
  });
  await import('../../public/user/app.js?' + name);
  const mic = element('mic-control');
  const biometric = element('biometric');
  biometric.hidden = true;
  mic.dispatchEvent(new Event('click'));
  const [first] = recordings;
  first.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'yes' }], { isFinal: true })] });
  first.onend();
  await waitFor(() => replies.length === 1, 'The biometric prompt should be spoken.');
  replies[0].onend();
  await waitFor(() => !biometric.disabled, 'The biometric button should be usable.');
  assert.equal(recordings.length, 1);
  return { mic, biometric, stop, micStatus: element('mic-status') };
}

test('browser voice resumes after the biometric receipt finishes speaking', async t => {
  const { biometric, micStatus } = await reachBiometric(t, 'resume');
  const statusAtPrompt = micStatus.textContent;
  biometric.dispatchEvent(new Event('click'));
  await waitFor(() => replies.length === 2, 'The receipt should be spoken.');
  assert.equal(recordings.length, 1);
  replies[1].onend();
  await waitFor(() => recordings.length === 2, 'Listening should resume after the receipt.');
  assert.equal(statusAtPrompt, 'Mic paused');
  assert.equal(micStatus.textContent, 'Mic on');
});

test('Escape during the biometric step keeps the mic off after completion', async t => {
  const { biometric, mic, stop, micStatus } = await reachBiometric(t, 'stop');
  stop();
  assert.equal(micStatus.textContent, 'Mic off');
  biometric.dispatchEvent(new Event('click'));
  await waitFor(() => replies.length === 2, 'The receipt should still be spoken.');
  replies[1].onend();
  await waitFor(() => !mic.disabled, 'The owner controls should be usable after the receipt.');
  assert.equal(recordings.length, 1);
  assert.equal(micStatus.textContent, 'Mic off');
});
