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
