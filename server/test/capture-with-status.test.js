import assert from 'node:assert/strict';
import test from 'node:test';
import { captureWithStatus } from '../../public/shared/capture-with-status.js';

const cooling = { state: 'COOLING', speakText: 'Your guardian approved' };

function setup() {
  const session = new AbortController();
  let recordSignal;
  let say;
  let finish;
  let update;
  const delivered = captureWithStatus(
    (signal, onSpeech) => {
      recordSignal = signal;
      say = onSpeech;
      return new Promise(resolve => {
        finish = resolve;
        signal.addEventListener('abort', () => resolve(null), { once: true });
      });
    },
    () => new Promise(resolve => { update = resolve; }),
    session.signal,
    'AWAITING_GUARDIAN',
  );
  return {
    delivered, session, say: () => say(), finish: value => finish(value), update: status => update(status),
    aborted: () => recordSignal.aborted,
  };
}

test('approval during speech delivers the recorded command before the cooling notice', async () => {
  const t = setup();
  t.say();
  t.update(cooling);
  await Promise.resolve();
  assert.equal(t.aborted(), false);
  t.finish('cancel');
  assert.deepEqual(await t.delivered, { input: 'cancel' });
});

test('approval still announces cooling when the detected speech produced no usable turn', async () => {
  const t = setup();
  t.say();
  t.update(cooling);
  t.finish(null);
  assert.deepEqual(await t.delivered, { result: cooling });
});

test('approval during silence stops recording before the cooling notice is played', async () => {
  const t = setup();
  t.update(cooling);
  assert.deepEqual(await t.delivered, { result: cooling });
  assert.equal(t.aborted(), true);
});

test('stopping the mic explicitly still discards a preserved recording', async () => {
  const t = setup();
  t.say();
  t.update(cooling);
  await Promise.resolve();
  t.session.abort();
  assert.deepEqual(await t.delivered, {});
  assert.equal(t.aborted(), true);
});

test('guardian denial interrupts a recording to announce the outcome', async () => {
  const t = setup();
  t.say();
  const denied = { state: 'CANCELLED' };
  t.update(denied);
  assert.deepEqual(await t.delivered, { result: denied });
  assert.equal(t.aborted(), true);
});
