import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, istDayBounds } from '../core/policy.js';

const wallet = { frozen: 0, balance_paise: 500000, per_payment_cap_paise: 500000, daily_limit_paise: 500000, tier1_max_paise: 50000, tier2_max_paise: 200000 };
const defaults = { wallet, amountPaise: 10000, payee: { trusted: 1 }, dailyTotalPaiseTodayIST: 0 };

for (const [expected, amountPaise, changes, daily] of [
  ['wallet_frozen', 110, { frozen: 1 }, 0],
  ['invalid_amount', 150, {}, 0],
  ['invalid_amount', 0, {}, 0],
  ['over_per_payment_cap', 510000, { balance_paise: 10 }, 0],
  ['insufficient_balance', 10000, { balance_paise: 9900 }, 500000],
  ['over_daily_limit', 10000, {}, 490100],
]) {
  test('policy denies ' + expected + ' for ' + amountPaise + ' paise', () => {
    assert.equal(evaluate({ ...defaults, amountPaise, wallet: { ...wallet, ...changes }, dailyTotalPaiseTodayIST: daily }).denyReason, expected);
  });
}

for (const [rupees, tier, count] of [[500, 1, 2], [501, 2, 3], [2000, 2, 3], [2001, 3, 5]]) {
  test('policy assigns tier ' + tier + ' at ₹' + rupees, () => {
    const decision = evaluate({ ...defaults, amountPaise: rupees * 100 });
    assert.equal(decision.allowed, true);
    assert.equal(decision.tier, tier);
    assert.equal(decision.requiredSteps.length, count);
  });
}

test('new and untrusted payees need guardian approval', () => {
  for (const payee of [null, { trusted: 0 }]) {
    assert.deepEqual(evaluate({ ...defaults, payee }).requiredSteps, ['readback', 'challenge', 'biometric_mock', 'guardian_approval', 'cooling']);
  }
});

test('IST midnight resets the spending window at 18:30 UTC', () => {
  const boundary = Date.parse('2026-11-28T18:30:00.000Z');
  assert.equal(istDayBounds(boundary - 1).end, boundary);
  assert.equal(istDayBounds(boundary).start, boundary);
});
test('optional escalation raises a payment exactly one tier across the IST night window', () => {
  const at = value => Date.parse('2026-11-29T' + value + '+05:30');
  const flags = { ...defaults, escalate: true, recentPayments: Array(10).fill(1000) };
  for (const time of ['23:00:00', '00:00:00', '04:59:59']) {
    assert.equal(evaluate({ ...flags, nowIST: at(time) }).tier, 2);
  }
  for (const time of ['05:00:00', '22:59:59']) {
    assert.equal(evaluate({ ...flags, recentPayments: [], nowIST: at(time) }).tier, 1);
  }
  assert.equal(evaluate({ ...flags, escalate: false, nowIST: at('23:00:00') }).tier, 1);
});

test('optional escalation compares against strictly three times the recent mean', () => {
  const flags = { ...defaults, escalate: true, nowIST: Date.parse('2026-11-29T12:00:00+05:30'), recentPayments: [2000, 4000] };
  assert.equal(evaluate({ ...flags, amountPaise: 9000 }).tier, 1);
  assert.equal(evaluate({ ...flags, amountPaise: 9100 }).tier, 2);
  assert.equal(evaluate({ ...flags, amountPaise: 60000 }).tier, 3);
});
