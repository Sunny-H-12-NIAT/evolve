import { audit, alertGuardian } from '../core/audit.js';
import { evaluate, istDayBounds } from '../core/policy.js';

export function walletRow(db) {
  return db.prepare('SELECT * FROM wallet WHERE id = 1').get();
}

export function walletView(db) {
  const row = walletRow(db);
  return {
    balancePaise: row.balance_paise, perPaymentCapPaise: row.per_payment_cap_paise,
    dailyLimitPaise: row.daily_limit_paise, tier1MaxPaise: row.tier1_max_paise, tier2MaxPaise: row.tier2_max_paise,
    frozen: !!row.frozen, preferredLanguage: row.preferred_language,
  };
}

export function payees(db) {
  return db.prepare('SELECT * FROM payees WHERE deleted_at IS NULL ORDER BY display_name, id').all()
    .map(row => ({ id: row.id, display_name: row.display_name, nicknames: JSON.parse(row.nicknames_json), mock_id: row.mock_id, trusted: !!row.trusted }));
}

export function dailyTotal(db, now) {
  const { start, end } = istDayBounds(now);
  return db.prepare("SELECT coalesce(sum(amount_paise), 0) FROM payments WHERE status = 'executed' AND executed_at >= ? AND executed_at < ?")
    .pluck().get(start, end);
}

export function paymentPolicy(db, amountPaise, payee, wallet, now, escalate) {
  const recentPayments = escalate
    ? db.prepare("SELECT amount_paise FROM payments WHERE status = 'executed' ORDER BY executed_at DESC, rowid DESC LIMIT 10").pluck().all()
    : [];
  return evaluate({ amountPaise, payee, wallet, dailyTotalPaiseTodayIST: dailyTotal(db, now), escalate, recentPayments, nowIST: now });
}

export function topUp(db, rupees, now = Date.now()) {
  return db.transaction(() => {
    const amountPaise = rupees * 100;
    const balance = walletRow(db).balance_paise + amountPaise;
    if (!Number.isSafeInteger(balance)) return null;
    db.prepare('UPDATE wallet SET balance_paise = ? WHERE id = 1').run(balance);
    db.prepare("INSERT INTO ledger (type, amount_paise, balance_after_paise, created_at) VALUES ('topup', ?, ?, ?)")
      .run(amountPaise, balance, now);
    audit(db, 'guardian', 'topup', { amountPaise }, now);
    return walletView(db);
  }).immediate();
}

export function setFrozen(db, frozen, actor, reason = 'frozen', now = Date.now()) {
  return db.transaction(() => {
    db.prepare('UPDATE wallet SET frozen = ? WHERE id = 1').run(Number(frozen));
    audit(db, actor, frozen ? 'freeze' : 'unfreeze', { reason }, now);
    if (frozen) alertGuardian(db, reason, reason === 'not_me' ? 'alert_not_me' : 'alert_frozen', now);
    return walletView(db);
  }).immediate();
}

export function executePayment(db, id, now = Date.now(), expectedMockId, escalate = false) {
  return db.transaction(() => {
    const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
    if (!payment) return { status: 'missing' };
    const ledger = db.prepare("SELECT balance_after_paise FROM ledger WHERE payment_id = ? AND type = 'debit'").get(id);
    if (payment.status === 'executed') return { status: 'executed', payment, balancePaise: ledger.balance_after_paise };
    const readyForTierOne = payment.tier === 1 && payment.status === 'awaiting_confirm';
    const readyForTierTwo = payment.tier === 2 && payment.status === 'awaiting_biometric';
    const readyForTierThree = payment.tier === 3 && payment.status === 'cooling' && db.prepare(`
      SELECT 1 FROM approvals JOIN sessions USING (payment_id)
      WHERE payment_id = ? AND approvals.status = 'approved' AND sessions.state = 'COOLING' AND sessions.step_expires_at <= ?
    `).get(id, now);
    if (!readyForTierOne && !readyForTierTwo && !readyForTierThree) return { status: payment.status, reason: payment.failure_reason };
    const wallet = walletRow(db);
    const payee = db.prepare('SELECT trusted, display_name, mock_id FROM payees WHERE id = ? AND deleted_at IS NULL').get(payment.payee_id);
    const decision = paymentPolicy(db, payment.amount_paise, payee, wallet, now, escalate);
    const identityChanged = payment.payee_id !== null && (payee?.display_name !== payment.payee_name ||
      (expectedMockId !== undefined && payee?.mock_id !== expectedMockId));
    const reason = decision.denyReason ?? (wallet.locked_until > now ? 'speaker_locked' : null)
      ?? (decision.tier > payment.tier || identityChanged ? 'policy_changed' : null);
    if (reason) {
      db.prepare("UPDATE payments SET status = 'denied', failure_reason = ?, updated_at = ? WHERE id = ?").run(reason, now, id);
      audit(db, 'system', 'payment_denied', { id, reason }, now);
      return { status: 'denied', reason };
    }

    const balance = wallet.balance_paise - payment.amount_paise;
    db.prepare('UPDATE wallet SET balance_paise = ? WHERE id = 1').run(balance);
    db.prepare("INSERT INTO ledger (payment_id, type, amount_paise, balance_after_paise, created_at) VALUES (?, 'debit', ?, ?, ?)")
      .run(id, payment.amount_paise, balance, now);
    db.prepare("UPDATE payments SET status = 'executed', executed_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    audit(db, 'system', 'payment_executed', { id, amountPaise: payment.amount_paise }, now);
    return { status: 'executed', payment, balancePaise: balance };
  }).immediate();
}
