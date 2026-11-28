import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { config } from '../config.js';
import { openDb } from '../db.js';
import { createApp } from '../index.js';
import { encodeWav } from '../../public/shared/wav.js';

async function fixture(t, overrides = {}, providers = {}) {
  const db = openDb(':memory:');
  let now = Date.now();
  const settings = { ...config, demoMode: true, sttProvider: 'mock', ttsProvider: 'browser', speakerVerifyMode: 'mock', stepTimeoutSeconds: 30, ...overrides };
  const server = createApp({ db, settings, now: () => now, ...providers }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const host = 'http://127.0.0.1:' + server.address().port;
  async function turn(text, sessionId) {
    const data = new FormData();
    if (typeof text === 'string') data.set('text', text);
    else data.set('audio', text, 'turn.wav');
    if (sessionId) data.set('sessionId', sessionId);
    const response = await fetch(host + '/api/voice/turn', { method: 'POST', headers: { 'Accept-Language': 'en-IN' }, body: data });
    assert.equal(response.status, 200);
    return response.json();
  }
  const words = id => JSON.parse(db.prepare('SELECT challenge_json FROM sessions WHERE id = ?').pluck().get(id)).words.join(' ');
  const balance = () => db.prepare('SELECT balance_paise FROM wallet').pluck().get();
  return { db, turn, words, balance, host, tick: ms => { now += ms; } };
}

test('live mode verifies each audio reply, locks across sessions, and skips verification for freeze', async t => {
  const audio = encodeWav(new Float32Array(16000).fill(.1));
  let transcript = 'pay Ramu 100';
  let score = .9;
  let checks = 0;
  const { turn, words, db, balance } = await fixture(t, { sttProvider: 'sarvam', sarvamApiKey: 'test', speakerVerifyMode: 'on', speakerThreshold: .35 }, {
    fetchSpeech: async () => Response.json({ transcript, language_code: 'en-IN' }),
    fetchSpeaker: async (url, request) => {
      assert.equal(new URL(url).pathname, '/verify');
      assert.equal(new URL(url).searchParams.get('threshold'), '0.35');
      assert.equal(request.headers['Content-Type'], 'audio/wav');
      checks++;
      return Response.json({ score, accepted: score >= .35 });
    },
  });
  const start = await turn(audio);
  assert.equal(start.state, 'CONFIRMING');
  transcript = words(start.sessionId) + ' yes';
  score = .25;
  const firstFailure = await turn(audio, start.sessionId);
  assert.equal(firstFailure.state, 'CONFIRMING');
  assert.match(firstFailure.speakText, /recognise your voice/);
  assert.equal(balance(), 300000);
  transcript = 'pay Ramu 100';
  await turn(audio);
  assert.equal((await turn(audio)).state, 'LOCKED');
  assert.equal(db.prepare("SELECT type FROM alerts WHERE type = 'speaker_lockout'").pluck().get(), 'speaker_lockout');
  score = .9;
  assert.equal((await turn(audio, start.sessionId)).state, 'LOCKED');
  assert.equal(checks, 5);
  transcript = 'not me';
  assert.match((await turn(audio)).speakText, /froze the wallet/);
  assert.equal(checks, 5);
  assert.equal(balance(), 300000);
});

test('a successful speaker check clears previous failures and a service outage still permits help and balance', async t => {
  const audio = encodeWav(new Float32Array(16000).fill(.1));
  let transcript = 'pay Ramu 100';
  let score = .2;
  const { turn, db } = await fixture(t, { sttProvider: 'sarvam', sarvamApiKey: 'test', speakerVerifyMode: 'on' }, {
    fetchSpeech: async () => Response.json({ transcript, language_code: 'en-IN' }),
    fetchSpeaker: async () => score === null ? new Response(null, { status: 503 }) : Response.json({ score, accepted: score >= .35 }),
  });
  await turn(audio);
  await turn(audio);
  score = .8;
  assert.equal((await turn(audio)).state, 'CONFIRMING');
  score = .2;
  assert.notEqual((await turn(audio)).state, 'LOCKED');
  assert.equal(db.prepare("SELECT count(*) FROM alerts WHERE type = 'speaker_lockout'").pluck().get(), 0);
  score = null;
  assert.match((await turn(audio)).speakText, /verification is unavailable/);
  for (const [command, pattern] of [['balance', /3,000/], ['help', /Say pay/]]) {
    transcript = command;
    assert.match((await turn(audio)).speakText, pattern);
  }
});

test('owner disambiguates two Nikhils, confirms the read-back, and hears the receipt once per debit', async t => {
  const { turn, words, balance, db } = await fixture(t);
  const start = await turn('Nikhil ki 100 rupees kottu wallet nundi');
  assert.equal(start.state, 'DISAMBIGUATING');
  assert.match(start.speakText, /Nikhil Reddy.+Nikhil Sharma/);
  const prompt = await turn('Reddy', start.sessionId);
  assert.equal(prompt.state, 'CONFIRMING');
  assert.equal(balance(), 300000);
  const answer = words(start.sessionId) + ' yes';
  const replies = await Promise.all([turn(answer, start.sessionId), turn(answer, start.sessionId)]);
  assert.ok(replies.some(reply => reply.state === 'DONE' && reply.speakText.includes('Nikhil Reddy')));
  assert.equal(balance(), 290000);
  assert.equal(db.prepare("SELECT count(*) FROM ledger WHERE type = 'debit'").pluck().get(), 1);
});

test('second wrong challenge cancels even if the owner said yes', async t => {
  const { turn, balance } = await fixture(t);
  const start = await turn('pay Ramu 200');
  assert.equal(start.state, 'CONFIRMING');
  assert.equal((await turn('yes', start.sessionId)).state, 'CONFIRMING');
  assert.equal((await turn('wrong words yes', start.sessionId)).state, 'CANCELLED');
  assert.equal(balance(), 300000);
});

test('a cancel word overrides a valid challenge', async t => {
  const { turn, words, balance } = await fixture(t);
  const start = await turn('pay Ramu 100');
  const reply = await turn(words(start.sessionId) + ' yes stop', start.sessionId);
  assert.equal(reply.state, 'CANCELLED');
  assert.equal(balance(), 300000);
});

test('a late confirmation expires the payment', async t => {
  const { turn, words, balance, tick, db } = await fixture(t);
  const start = await turn('pay Ramu 200');
  const answer = words(start.sessionId) + ' yes';
  tick(30_000);
  assert.equal((await turn(answer, start.sessionId)).state, 'CANCELLED');
  assert.equal(db.prepare('SELECT status FROM payments').pluck().get(), 'expired');
  assert.equal(balance(), 300000);
});

test('a guardian identity edit between read-back and confirmation prevents a debit', async t => {
  const { turn, words, db, balance } = await fixture(t);
  const start = await turn('pay Ramu 100');
  db.prepare("UPDATE payees SET mock_id = 'changed' WHERE display_name = 'Ramu Kirana'").run();
  const reply = await turn(words(start.sessionId) + ' yes', start.sessionId);
  assert.equal(reply.state, 'CANCELLED');
  assert.equal(db.prepare('SELECT failure_reason FROM payments').pluck().get(), 'policy_changed');
  assert.equal(balance(), 300000);
});

test('not me freezes for any voice, interrupts the pending payment, and raises an alert', async t => {
  const { turn, db, balance } = await fixture(t);
  const start = await turn('pay Ramu 200');
  const reply = await turn('not me', start.sessionId);
  assert.equal(reply.state, 'CANCELLED');
  assert.equal(db.prepare('SELECT frozen FROM wallet').pluck().get(), 1);
  assert.equal(db.prepare('SELECT type FROM alerts').pluck().get(), 'not_me');
  assert.equal(balance(), 300000);
});

test('owner cannot bypass missing guardian and biometric steps', async t => {
  const { turn, words, balance } = await fixture(t);
  for (const command of ['pay Asha 100', 'pay Ramu 600']) {
    const start = await turn(command);
    assert.equal(start.state, 'CONFIRMING');
    const reply = await turn(words(start.sessionId) + ' yes', start.sessionId);
    assert.equal(reply.state, 'CANCELLED');
  }
  assert.equal(balance(), 300000);
});

test('speaker on blocks payments before enrollment is available, while balance and freeze work', async t => {
  const { turn, db } = await fixture(t, { speakerVerifyMode: 'on' });
  const denied = await turn('pay Ramu 100');
  assert.equal(denied.state, 'CANCELLED');
  const balance = await turn('balance', denied.sessionId);
  assert.match(balance.speakText, /3,?000/);
  await turn('not me', denied.sessionId);
  assert.equal(db.prepare('SELECT frozen FROM wallet').pluck().get(), 1);
});
