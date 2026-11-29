import assert from 'node:assert/strict';
import test from 'node:test';

let instance;
globalThis.window = {
  SpeechRecognition: class {
    constructor() { instance = this; }
    start() { this.started = true; }
    abort() { this.aborted = true; }
  },
};
const { recognizeInBrowser } = await import('../../public/shared/browser-recognition.js');

test('a finalized browser transcript is returned once the mic closes', async () => {
  const recording = recognizeInBrowser('hi', new AbortController().signal);
  assert.equal(instance.lang, 'hi-IN');
  assert.equal(instance.started, true);
  instance.onresult({
    resultIndex: 0,
    results: [Object.assign([{ transcript: 'check balance' }], { isFinal: true })],
  });
  instance.onend();
  assert.equal(await recording, 'check balance');
});

test('browser recognition reports speech onset before the final transcript', async () => {
  let heardSpeech = false;
  const recording = recognizeInBrowser('en', new AbortController().signal, () => { heardSpeech = true; });
  instance.onspeechstart();
  assert.equal(heardSpeech, true);
  instance.onend();
  await recording;
});

test('stopping the mic drops a pending transcript and aborts browser capture', async () => {
  const controller = new AbortController();
  const recording = recognizeInBrowser('en', controller.signal);
  controller.abort();
  assert.equal(await recording, null);
  assert.equal(instance.aborted, true);
});

test('browser network errors can be shown without keeping capture active', async () => {
  const recording = recognizeInBrowser('en', new AbortController().signal);
  instance.onerror({ error: 'network' });
  await assert.rejects(recording, /network/);
  assert.equal(instance.aborted, true);
});
