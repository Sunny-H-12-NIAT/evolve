const steps = ['readback', 'challenge', 'biometric_mock', 'guardian_approval', 'cooling'];
const day = 86_400_000;
const istOffset = 19_800_000;

export function istDayBounds(now = Date.now()) {
  const start = Math.floor((now + istOffset) / day) * day - istOffset;
  return { start, end: start + day };
}

export function evaluate({ amountPaise, payee, wallet, dailyTotalPaiseTodayIST,
  escalate = false, recentPayments = [], nowIST = Date.now() }) {
  let denyReason = null;
  if (wallet.frozen) denyReason = 'wallet_frozen';
  else if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise % 100) denyReason = 'invalid_amount';
  else if (amountPaise > wallet.per_payment_cap_paise) denyReason = 'over_per_payment_cap';
  else if (amountPaise > wallet.balance_paise) denyReason = 'insufficient_balance';
  else if (dailyTotalPaiseTodayIST + amountPaise > wallet.daily_limit_paise) denyReason = 'over_daily_limit';
  if (denyReason) return { allowed: false, denyReason, tier: null, requiredSteps: [] };

  let tier = 3;
  if (payee?.trusted && amountPaise <= wallet.tier2_max_paise) tier = amountPaise <= wallet.tier1_max_paise ? 1 : 2;
  if (escalate && tier < 3) {
    const localHour = (nowIST - istDayBounds(nowIST).start) / 3_600_000;
    const lastTen = recentPayments.slice(0, 10);
    const sum = lastTen.reduce((total, amount) => total + amount, 0);
    const unusuallyLarge = lastTen.length > 0 && amountPaise * lastTen.length > 3 * sum;
    if (localHour < 5 || localHour >= 23 || unusuallyLarge) tier++;
  }
  return { allowed: true, denyReason: null, tier, requiredSteps: steps.slice(0, [0, 2, 3, 5][tier]) };
}
