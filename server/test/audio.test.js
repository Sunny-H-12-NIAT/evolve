import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { encodeWav } from '../../public/shared/wav.js';
import { config } from '../config.js';
import { openDb } from '../db.js';
import { createApp } from '../index.js';

const wav = seconds => encodeWav(Float32Array.from({ length: seconds * 16000 }, (_, i) => Math.sin(i / 10) / 2));
const base64 = 'UklGRnoAAABXQVZF';
const settings = { ...config, demoMode: true, sttProvider: 'sarvam', ttsProvider: 'sarvam', sarvamApiKey: 'test-key' };

async function fixture(t, fetchSpeech, overrides = {}) {
  const db = openDb(':memory:');
  const server = createApp({ db, settings: { ...settings, ...overrides }, fetchSpeech }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  return async data => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/voice/turn', { method: 'POST', body: data });
    return { status: response.status, ...await response.json() };
  };
}

function audioForm(audio = wav(1)) {
  const form = new FormData();
  form.set('audio', audio, 'turn.wav');
  return form;
}

test('browser PCM encoding is mono, 16 kHz, and clips out-of-range samples', async () => {
  const buffer = Buffer.from(await encodeWav(new Float32Array([-2, 0, 2])).arrayBuffer());
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buffer.toString('ascii', 8, 12), 'WAVE');
  assert.equal(buffer.readUInt16LE(22), 1);
  assert.equal(buffer.readUInt32LE(24), 16000);
  assert.equal(buffer.readUInt32LE(40), 6);
  assert.deepEqual([44, 46, 48].map(offset => buffer.readInt16LE(offset)), [-32768, 0, 32767]);
});

test('a WAV turn sends documented Sarvam requests and returns the speech in its detected language', async t => {
  const requests = [];
  const turn = await fixture(t, async (url, request) => {
    requests.push([url, request]);
    if (url.endsWith('/speech-to-text')) return Response.json({ transcript: 'बैलेंस', language_code: 'hi-IN' });
    return Response.json({ audios: [base64] });
  });
  const reply = await turn(audioForm());
  assert.equal(reply.status, 200);
  assert.equal(reply.transcript, 'बैलेंस');
  assert.equal(reply.lang, 'hi');
  assert.equal(reply.state, 'IDLE');
  assert.equal(reply.speakAudio, base64);
  assert.equal(requests.length, 2);
  const [[sttUrl, sttRequest], [ttsUrl, ttsRequest]] = requests;
  assert.equal(sttUrl, 'https://api.sarvam.ai/speech-to-text');
  assert.equal(sttRequest.headers['api-subscription-key'], 'test-key');
  assert.equal(sttRequest.body.get('file').type, 'audio/wav');
  assert.equal(sttRequest.body.get('model'), 'saaras:v4');
  assert.equal(sttRequest.body.get('language_code'), 'unknown');
  assert.equal(ttsUrl, 'https://api.sarvam.ai/text-to-speech');
  assert.equal(ttsRequest.headers['api-subscription-key'], 'test-key');
  assert.deepEqual(JSON.parse(ttsRequest.body), {
    model: 'bulbul:v3', speaker: 'shubh', text: reply.speakText, language_code: 'hi-IN', output_audio_codec: 'wav',
  });
});

test('STT errors are polite and TTS errors retain text for browser speech', async t => {
  let sttFails = true;
  const turn = await fixture(t, async url => {
    if (url.endsWith('/speech-to-text') && !sttFails) return Response.json({ transcript: 'check balance', language_code: 'en-IN' });
    return new Response('', { status: 502 });
  });
  const failed = await turn(audioForm());
  assert.equal(failed.status, 503);
  assert.equal(failed.error, 'could_not_hear');
  assert.ok(failed.speakText);
  sttFails = false;
  const fallback = await turn(audioForm());
  assert.equal(fallback.status, 200);
  assert.equal(fallback.speakAudio, undefined);
  assert.match(fallback.speakText, /3,000/);
});

test('invalid, oversized and overlong WAVs and live typed inputs stop before provider access', async t => {
  let calls = 0;
  const turn = await fixture(t, async () => { calls++; throw new Error('Unexpected provider request'); });
  const invalid = new Blob(['bad header'], { type: 'audio/wav' });
  const oversized = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'audio/wav' });
  for (const audio of [invalid, oversized, wav(11)]) {
    assert.equal((await turn(audioForm(audio))).status, 400);
  }
  const typed = new FormData();
  typed.set('text', 'pay Ramu 100');
  assert.equal((await turn(typed)).status, 400);
  assert.equal(calls, 0);
});
