import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { config } from '../server/config.js';
import { openDb } from '../server/db.js';
import { createApp } from '../server/index.js';

const directory = await mkdtemp(join(tmpdir(), 'evolve-rehearsal-'));
const python = process.env.EVOLVE_REHEARSAL_PYTHON || (process.platform === 'win32'
  ? join('.venv', 'Scripts', 'python.exe') : join('.venv', 'bin', 'python'));
let speaker;
let childExit;
let server;
let db;
let eventsReader;

async function startSpeaker() {
  speaker = spawn(python, ['-m', 'scripts.rehearsal_speaker', directory], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...process.env, HF_HUB_OFFLINE: '1', TORCH_FORCE_WEIGHTS_ONLY_LOAD: '1' },
  });
  childExit = once(speaker, 'exit').catch(() => []);
  const output = createInterface({ input: speaker.stdout });
  const address = await Promise.race([
    once(output, 'line', { signal: AbortSignal.timeout(60_000) })
      .then(([line]) => 'http://127.0.0.1:' + JSON.parse(line).port),
    childExit.then(() => { throw new Error('The speaker helper stopped before startup. Check the Python and model setup.'); }),
  ]);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (speaker.exitCode !== null) throw new Error('The speaker helper exited during startup.');
    const health = await fetch(address + '/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (health?.ok) {
      assert.equal((await health.json()).enrolled, false);
      return address;
    }
    await wait(250);
  }
  throw new Error('The speaker service did not report healthy.');
}

function voiceUpload(wav, sessionId) {
  const body = new FormData();
  body.set('audio', new Blob([wav], { type: 'audio/wav' }), 'turn.wav');
  if (sessionId) body.set('sessionId', sessionId);
  return { method: 'POST', body };
}

function challenge(reply) {
  const match = reply.speakText.match(/say:\s*([^,]+),\s*then yes/i);
  assert.ok(match, 'The challenge must be spoken in the response');
  return match[1] + ' yes';
}

try {
  const speakerUrl = await startSpeaker();
  const ownerAudio = await readFile(join(directory, 'owner.wav'));
  const strangerAudio = await readFile(join(directory, 'stranger.wav'));
  const testAudio = ownerAudio.toString('base64');
  const stt = [];
  const synthesis = [];
  let verificationRequests = 0;
  let now = Date.parse('2026-11-29T12:00:00+05:30');
  db = openDb(':memory:');

  const app = createApp({
    db, now: () => now,
    settings: {
      ...config, demoMode: true, guardianPin: '1234', sttProvider: 'sarvam',
      ttsProvider: 'sarvam', sarvamApiKey: 'rehearsal-stub',
      speakerVerifyMode: 'on', speakerUrl, speakerThreshold: .35, coolingSeconds: 10, policyEscalation: false,
    },
    fetchSpeaker: (url, options) => {
      if (new URL(url).pathname === '/verify') verificationRequests++;
      return fetch(url, options);
    },
    fetchSpeech: async (url, options) => {
      if (url === 'https://api.sarvam.ai/speech-to-text') {
        const item = stt.shift();
        if (!item) return new Response(null, { status: 400 });
        const wav = Buffer.from(await options.body.get('file').arrayBuffer());
        assert.ok(wav.equals(item.wav), 'The microphone WAV must reach the STT adapter');
        return Response.json({ transcript: item.text, language_code: 'en-IN' });
      }
      assert.equal(url, 'https://api.sarvam.ai/text-to-speech');
      synthesis.push(JSON.parse(options.body).text);
      return Response.json({ audios: [testAudio] });
    },
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  let cookie;
  async function api(route, options = {}) {
    const response = await fetch(base + route, {
      ...options, signal: AbortSignal.timeout(12_000),
      headers: { ...options.headers, ...(cookie && { Cookie: cookie }) },
    });
    assert.equal(response.status, 200, route + ': ' + response.status);
    if (route === '/guardian/login') cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  function post(route, payload = {}) {
    return api(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
  }
  async function turn(text, sessionId, wav = ownerAudio) {
    stt.push({ text, wav });
    const reply = await api('/voice/turn', voiceUpload(wav, sessionId));
    assert.equal(reply.speakAudio, testAudio);
    assert.equal(synthesis.at(-1), reply.speakText);
    return reply;
  }
  const status = (sessionId, previousState) => api('/voice/status?' + new URLSearchParams({ sessionId, previousState }));
  const wallet = () => api('/wallet');

  await post('/guardian/login', { pin: '1234' });
  const eventStream = await fetch(base + '/guardian/events', {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(90_000),
  });
  assert.equal(eventStream.status, 200);
  eventsReader = eventStream.body.getReader();
  assert.match(Buffer.from((await eventsReader.read()).value).toString(), /: ready/);
  async function expectEvent(event, matches = () => true) {
    let text = '';
    for (;;) {
      const { value, done } = await Promise.race([
        eventsReader.read(),
        wait(3000, null, { ref: false }).then(() => { throw new Error('Missing guardian event: ' + event); }),
      ]);
      assert.ok(!done, 'The guardian event stream closed');
      text += Buffer.from(value).toString();
      const parts = text.split('\n\n');
      for (const item of parts.slice(0, -1)) {
        const lines = item.split('\n');
        if (lines[0] === 'event: ' + event && matches(JSON.parse(lines[1].slice(6)))) return;
      }
      text = parts.at(-1);
    }
  }
  assert.equal((await post('/guardian/topup', { rupees: 500 })).balancePaise, 350000);
  const payees = await api('/guardian/payees');
  assert.equal(payees.find(p => p.display_name === 'Nikhil Reddy')?.trusted, true);
  assert.equal(payees.find(p => p.display_name === 'Suresh')?.trusted, false);
  console.log('1. Guardian signed in, topped up ₹500, and verified both payee trust settings.');

  for (let i = 0; i < 11; i++) {
    const sample = await readFile(join(directory, 'enroll-' + i + '.wav'));
    assert.equal((await api('/enroll/sample', voiceUpload(sample))).count, i + 1);
  }
  assert.equal((await post('/enroll/finish')).count, 11);
  assert.equal((await api('/enroll/status')).enrolled, true);
  console.log('2. The real speaker model enrolled eleven audio samples.');

  const first = await turn('Nikhil ki 100 rupees kottu');
  assert.equal(first.state, 'DISAMBIGUATING');
  assert.match(first.speakText, /Nikhil Reddy.+Nikhil Sharma/);
  const readBack = await turn('Reddy', first.sessionId);
  assert.equal(readBack.state, 'CONFIRMING');
  assert.match(readBack.speakText, /100 rupees to Nikhil Reddy/);
  const receipt = await turn(challenge(readBack), first.sessionId);
  assert.equal(receipt.state, 'DONE');
  assert.match(receipt.speakText, /Paid 100 rupees to Nikhil Reddy/);
  await expectEvent('payment_executed');
  assert.equal((await wallet()).balancePaise, 340000);
  console.log('3. The enrolled owner selected Nikhil Reddy, answered the spoken challenge, and paid ₹100.');

  const stranger = await turn('Nikhil ki 100 rupees kottu', first.sessionId, strangerAudio);
  assert.match(stranger.speakText, /could not recognise your voice/i);
  assert.equal((await wallet()).balancePaise, 340000);
  console.log('4. The same transcript from a different speaker was rejected with the balance unchanged.');

  const ask = await turn('Pay Suresh 300 rupees', first.sessionId);
  assert.match(ask.speakText, /guardian.+approval/);
  const biometric = await turn(challenge(ask), first.sessionId);
  assert.equal(biometric.ui.showBiometricButton, true);
  assert.equal((await post('/voice/biometric-mock', { sessionId: first.sessionId })).state, 'AWAITING_GUARDIAN');
  await expectEvent('approval_needed');
  const [approval] = await api('/guardian/approvals');
  assert.equal(approval.payeeName, 'Suresh');
  await post('/guardian/approvals/' + approval.id, { decision: 'approve' });
  const cooling = await status(first.sessionId, 'AWAITING_GUARDIAN');
  assert.equal(cooling.state, 'COOLING');
  assert.match(cooling.speakText, /10 seconds/);
  assert.equal(cooling.speakAudio, testAudio);
  now += 9999;
  app.locals.settleVoicePayments();
  assert.equal((await wallet()).balancePaise, 340000);
  now += 1;
  app.locals.settleVoicePayments();
  const afterCooling = await status(first.sessionId, 'COOLING');
  assert.equal(afterCooling.state, 'DONE');
  assert.match(afterCooling.speakText, /Paid 300 rupees to Suresh/);
  await expectEvent('payment_executed');
  assert.equal((await wallet()).balancePaise, 310000);
  console.log('5. Suresh required approval and settled once, exactly when the ten-second window ended.');

  const checked = verificationRequests;
  const freeze = await turn('not me', first.sessionId, strangerAudio);
  assert.match(freeze.speakText, /froze the wallet/i);
  assert.equal(verificationRequests, checked, 'An emergency freeze must bypass speaker verification');
  await expectEvent('wallet_frozen');
  const activity = await api('/guardian/activity');
  assert.ok(activity.alerts.some(item => item.type === 'not_me'));
  assert.equal((await wallet()).frozen, true);
  assert.equal(activity.ledger.filter(item => item.type === 'debit').length, 2);
  assert.equal(stt.length, 0);
  console.log('6. A different voice froze the wallet and the guardian received the alert.');
  console.log('Rehearsal passed with real speaker verification, public audio fixtures, and stubbed Sarvam responses.');
} finally {
  await eventsReader?.cancel();
  if (server) await new Promise(resolve => server.close(resolve));
  db?.close();
  speaker?.stdin.end();
  await childExit;
  for (const filename of await readdir(directory)) await unlink(join(directory, filename));
  await rmdir(directory);
}
