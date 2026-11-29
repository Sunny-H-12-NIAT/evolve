import assert from 'node:assert/strict';
import test from 'node:test';
import { createTurnCapture } from '../../public/shared/turn-capture.js';

const rate = 16000;
const frame = (seconds, volume = 0) => new Float32Array(Math.round(rate * seconds)).fill(volume);

test('a brief click during otherwise silent capture produces no speech turn', () => {
  const turn = createTurnCapture(rate);
  assert.equal(turn.push(frame(.04, .9)), false);
  assert.equal(turn.push(frame(1.5)), false);
  assert.equal(turn.push(frame(7)), true);
  assert.equal(turn.finish(), null);
});

test('a turn keeps both parts of a command across a short pause and drops excess quiet audio', () => {
  const turn = createTurnCapture(rate);
  turn.push(frame(1));
  turn.push(frame(.25, .2));
  assert.equal(turn.push(frame(.7)), false);
  turn.push(frame(.25, .3));
  assert.equal(turn.push(frame(1.19)), false);
  assert.equal(turn.push(frame(.02)), true);
  const audio = turn.finish();
  assert.ok(audio.length < rate * 2);
  assert.equal(audio.filter(value => Math.abs(value - .2) < .001).length, rate * .25);
  assert.equal(audio.filter(value => Math.abs(value - .3) < .001).length, rate * .25);
});

test('ongoing speech is capped at eight seconds', () => {
  const turn = createTurnCapture(rate);
  assert.equal(turn.push(frame(9, .2)), true);
  assert.equal(turn.finish().length, rate * 8);
});

test('capture reports voice onset once and ignores short isolated clicks', () => {
  let starts = 0;
  const turn = createTurnCapture(rate, () => starts++);
  turn.push(frame(.04, .8));
  turn.push(frame(.2));
  assert.equal(starts, 0);
  turn.push(frame(.08, .12));
  turn.push(frame(.4));
  turn.push(frame(.1, .12));
  assert.equal(starts, 1);
});
