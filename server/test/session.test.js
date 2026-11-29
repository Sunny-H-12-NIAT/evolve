import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { config } from '../config.js';
import { openDb } from '../db.js';
import { createApp } from '../index.js';
import { createSessionEngine } from '../core/session.js';
import { createEvents } from '../routes/events.js';
import { encodeWav } from '../../public/shared/wav.js';

async function fixture(t, overrides = {}, providers = {}, startTime = Date.now()) {
  const db = openDb(':memory:');
  let now = startTime;
  const settings = { ...config, demoMode: true, sttProvider: 'mock', ttsProvider: 'browser', speakerVerifyMode: 'mock', stepTimeoutSeconds: 30, ...overrides };
  const app = createApp({ db, settings, now: () => now, ...providers });
  const server = app.listen(0, '127.0.0.1');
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
  return { db, turn, words, balance, host, app, tick: ms => { now += ms; } };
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

test('settlement refuses a previously confirmed tier if the night policy now requires more checks', async t => {
  const beforeCutoff = Date.parse('2026-11-29T22:59:58+05:30');
  const f = await fixture(t, { policyEscalation: true }, {}, beforeCutoff);
  const start = await f.turn('pay Ramu 100');
  const answer = f.words(start.sessionId) + ' yes';
  f.tick(3000);
  const reply = await f.turn(answer, start.sessionId);
  assert.equal(reply.state, 'CANCELLED');
  assert.equal(f.db.prepare('SELECT failure_reason FROM payments').pluck().get(), 'policy_changed');
  assert.equal(f.balance(), 300000);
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

const json = (host, path, data, cookie) => fetch(host + '/api' + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(data),
});

async function authorizeGuardian(host) {
  const response = await json(host, '/guardian/login', { pin: '1234' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function confirmPayment(f, text) {
  const started = await f.turn(text);
  assert.equal(started.state, 'CONFIRMING');
  return f.turn(f.words(started.sessionId) + ' yes', started.sessionId);
}

async function guardianFlow(f, text) {
  const confirmation = await confirmPayment(f, text);
  assert.equal(confirmation.state, 'AWAITING_BIOMETRIC');
  const { sessionId } = confirmation;
  const next = await json(f.host, '/voice/biometric-mock', { sessionId });
  assert.equal((await next.json()).state, 'AWAITING_GUARDIAN');
  const cookie = await authorizeGuardian(f.host);
  const response = await fetch(f.host + '/api/guardian/approvals', { headers: { Cookie: cookie } });
  const approvals = await response.json();
  assert.equal(approvals.length, 1);
  return {
    sessionId, cookie, approval: approvals[0],
    decide: decision => json(f.host, '/guardian/approvals/' + approvals[0].id, { decision }, cookie),
    status: async () => (await fetch(f.host + '/api/voice/status?sessionId=' + sessionId)).json(),
  };
}

test('tier two cannot bypass the challenge and executes only after mock biometrics', async t => {
  const f = await fixture(t);
  const start = await f.turn('pay Ramu 600');
  const mock = () => json(f.host, '/voice/biometric-mock', { sessionId: start.sessionId });
  assert.equal((await mock()).status, 409);
  const reply = await f.turn(f.words(start.sessionId) + ' yes', start.sessionId);
  assert.equal(reply.state, 'AWAITING_BIOMETRIC');
  assert.equal(reply.ui.showBiometricButton, true);
  assert.equal(f.balance(), 300000);
  assert.equal((await (await mock()).json()).state, 'DONE');
  assert.equal((await mock()).status, 409);
  assert.equal(f.balance(), 240000);
});

test('switching to live voice verification stops a payment confirmed in mock mode at the biometric step', async t => {
  const startTime = Date.parse('2026-11-29T12:00:00+05:30');
  const f = await fixture(t, {}, {}, startTime);
  const pending = await confirmPayment(f, 'pay Ramu 600');
  assert.equal(pending.state, 'AWAITING_BIOMETRIC');

  const live = createSessionEngine(f.db, { ...config, speakerVerifyMode: 'on' }, createEvents(), () => startTime + 100);
  const result = live.biometric(pending.sessionId);
  assert.equal(result.state, 'CANCELLED');
  assert.match(result.speakText, /start.+again.+check your voice/i);
  assert.equal(f.balance(), 300000);
});

test('switching to live voice verification stops mock-confirmed approvals and cooling', async t => {
  const startTime = Date.parse('2026-11-29T12:00:00+05:30');
  const f = await fixture(t, { coolingSeconds: 10 }, {}, startTime);
  const inCooling = await guardianFlow(f, 'pay Suresh 300');
  assert.equal((await inCooling.decide('approve')).status, 200);
  const needsApproval = await guardianFlow(f, 'pay Suresh 300');
  const live = createSessionEngine(f.db, { ...config, speakerVerifyMode: 'on' }, createEvents(), () => startTime + 10_000);
  assert.equal(live.approve(needsApproval.approval.id, 'approve'), false);
  live.sweep();
  assert.equal(live.status(inCooling.sessionId).state, 'CANCELLED');
  assert.equal(live.status(needsApproval.sessionId).state, 'CANCELLED');
  assert.equal(f.balance(), 300000);
  assert.equal(f.db.prepare("SELECT count(*) FROM ledger WHERE type = 'debit'").pluck().get(), 0);
});

test('a new payee requires guardian approval, and cooling settles once without a client poll', async t => {
  const f = await fixture(t, { coolingSeconds: 10 });
  const approval = await guardianFlow(f, 'pay Asha 100');
  assert.equal(approval.approval.payeeName, 'asha');
  assert.equal(approval.approval.amountPaise, 10000);
  assert.equal((await approval.decide('approve')).status, 200);
  assert.equal((await approval.decide('approve')).status, 409);
  assert.equal((await approval.status()).state, 'COOLING');
  f.tick(9_999);
  f.app.locals.settleVoicePayments();
  assert.equal(f.balance(), 300000);
  f.tick(1);
  f.app.locals.settleVoicePayments();
  assert.equal(f.balance(), 290000);
  assert.equal((await approval.status()).state, 'DONE');
  f.app.locals.settleVoicePayments();
  assert.equal(f.db.prepare("SELECT count(*) FROM ledger WHERE type = 'debit'").pluck().get(), 1);
});

test('guardian denial and a spoken cancellation during cooling both prevent debit', async t => {
  const f = await fixture(t);
  const denied = await guardianFlow(f, 'pay Suresh 300');
  assert.equal((await denied.decide('deny')).status, 200);
  assert.equal((await denied.status()).state, 'CANCELLED');
  const cancelled = await guardianFlow(f, 'pay Suresh 300');
  await cancelled.decide('approve');
  assert.equal((await f.turn('cancel', cancelled.sessionId)).state, 'CANCELLED');
  f.tick(11_000);
  f.app.locals.settleVoicePayments();
  assert.equal(f.balance(), 300000);
});

test('a guardian freeze during cooling is rechecked before settlement', async t => {
  const f = await fixture(t);
  const pending = await guardianFlow(f, 'pay Suresh 300');
  await pending.decide('approve');
  await json(f.host, '/guardian/freeze', { frozen: true }, pending.cookie);
  f.tick(11_000);
  f.app.locals.settleVoicePayments();
  assert.equal((await pending.status()).state, 'CANCELLED');
  assert.equal(f.db.prepare('SELECT failure_reason FROM payments').pluck().get(), 'wallet_frozen');
  assert.equal(f.balance(), 300000);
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
