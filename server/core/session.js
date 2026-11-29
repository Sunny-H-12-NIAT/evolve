import { randomUUID } from 'node:crypto';
import { alertGuardian, audit } from './audit.js';
import { matchesChallenge, newChallenge } from './challenge.js';
import { locale, translate } from './i18n.js';
import { matchesPhrase } from './lexicon.js';
import { choosePayee, resolvePayee } from './parser.js';
import { checkSpeaker } from './speaker-gate.js';
import { parseIntent } from '../adapters/llm/index.js';
import { executePayment, payees, paymentPolicy, setFrozen, walletRow } from '../routes/wallet.js';

const waitingStates = new Set(['DISAMBIGUATING', 'CONFIRMING', 'AWAITING_BIOMETRIC', 'AWAITING_GUARDIAN', 'COOLING']);
const confirmedStates = new Set(['AWAITING_BIOMETRIC', 'AWAITING_GUARDIAN', 'COOLING']);
const terminalStatuses = "'executed', 'cancelled', 'denied', 'expired'";

function number(lang, value) {
  return new Intl.NumberFormat(locale[lang]).format(value);
}

function readSession(db, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!row) return null;
  return { ...row, context: JSON.parse(row.context_json), challenge: JSON.parse(row.challenge_json), last: JSON.parse(row.last_message_json) };
}

export function createSessionEngine(db, settings, events, clock = Date.now) {
  const preferred = () => walletRow(db).preferred_language;
  const fresh = (lang, now) => {
    const session = { id: randomUUID(), state: 'IDLE', lang, context: {}, payment_id: null, challenge: null, last: null };
    db.prepare('INSERT INTO sessions (id, state, step_expires_at, lang, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(session.id, session.state, now, lang, now);
    return session;
  };
  const response = (session, transcript, message, kind = session.state) => {
    const { key, vars, expectsReply } = message;
    const speakText = translate(session.lang, key, vars);
    return {
      sessionId: session.id, state: session.state, transcript, lang: session.lang, speakText, expectsReply: !!expectsReply,
      ui: { headline: translate(session.lang, 'state_' + kind), detail: speakText, showBiometricButton: session.state === 'AWAITING_BIOMETRIC' },
    };
  };
  const reply = (session, transcript, state, key, vars = {}, expectsReply = false, until) => {
    const now = clock();
    const deadline = until ?? (state === session.state && waitingStates.has(state)
      ? session.step_expires_at : now + settings.stepTimeoutSeconds * 1000);
    Object.assign(session, { state, step_expires_at: deadline, last: { key, vars, expectsReply } });
    db.prepare(`UPDATE sessions SET state = ?, payment_id = ?, challenge_json = ?, step_expires_at = ?, lang = ?,
      context_json = ?, last_message_json = ? WHERE id = ?`).run(state, session.payment_id,
      JSON.stringify(session.challenge), deadline, session.lang, JSON.stringify(session.context), JSON.stringify(session.last), session.id);
    return response(session, transcript, session.last);
  };

  const finish = (session, transcript, status, reason, key = reason, emitted = []) => {
    const now = clock();
    const id = session.payment_id;
    if (id) {
      db.prepare("UPDATE payments SET status = ?, updated_at = ?, failure_reason = ? WHERE id = ? AND status NOT IN (" + terminalStatuses + ")")
        .run(status, now, reason, id);
      const withdrawn = db.prepare("UPDATE approvals SET status = 'denied', decided_at = ? WHERE payment_id = ? AND status = 'pending'").run(now, id);
      if (withdrawn.changes) emitted.push(['approval_changed', { paymentId: id }]);
    }
    audit(db, 'owner', 'payment_' + status, { id, reason }, now);
    session.challenge = null;
    session.context = {};
    return reply(session, transcript, 'CANCELLED', key);
  };

  function startPayment(session, transcript, amountRupees, payee, unknownName, quickCooling = false) {
    const now = clock();
    const amountPaise = amountRupees * 100;
    const wallet = walletRow(db);
    const decision = paymentPolicy(db, amountPaise, payee, wallet, now, settings.policyEscalation);
    if (!decision.allowed) return finish(session, transcript, 'denied', decision.denyReason);

    const name = payee?.display_name ?? unknownName;
    const id = randomUUID();
    db.prepare(`INSERT INTO payments (id, payee_id, payee_name, amount_paise, status, tier, required_steps_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'awaiting_confirm', ?, ?, ?, ?)`).run(id, payee?.id ?? null, name, amountPaise, decision.tier,
      JSON.stringify(decision.requiredSteps), now, now);
    session.payment_id = id;
    session.challenge = newChallenge(session.lang);
    session.context = { amountRupees, name, tier: decision.tier, mockId: payee?.mock_id, quickCooling };
    audit(db, 'owner', 'payment_draft', { id, amountPaise, tier: decision.tier }, now);
    audit(db, 'system', 'payment_challenge', { id }, now);
    return readback(session, transcript, !payee ? 'readback_new' : decision.tier === 3 ? 'readback_guardian' : 'readback');
  }

  function readback(session, transcript, key) {
    return reply(session, transcript, 'CONFIRMING', key, {
      amount: number(session.lang, session.context.amountRupees),
      payee: session.context.name, challenge: session.challenge.words.join(' '),
    }, true);
  }

  function disambiguate(session, transcript, candidates) {
    const list = new Intl.ListFormat(locale[session.lang], { type: 'disjunction' }).format(candidates.map(item => item.display_name));
    return reply(session, transcript, 'DISAMBIGUATING', 'ask_payee', { options: list }, true);
  }

  function confirm(session, transcript, emitted, verification) {
    if (!matchesChallenge(transcript, session.challenge)) {
      audit(db, 'owner', 'challenge_failed', { id: session.payment_id }, clock());
      if (session.challenge.retries) return finish(session, transcript, 'cancelled', 'challenge_failed');
      session.challenge = newChallenge(session.lang, 1);
      session.step_expires_at = clock() + settings.stepTimeoutSeconds * 1000;
      audit(db, 'system', 'payment_challenge', { id: session.payment_id, retry: true }, clock());
      return readback(session, transcript, 'readback_retry');
    }
    const speakerConfirmed = settings.speakerVerifyMode === 'on' && verification === 'accepted';
    session.context.speakerConfirmed = speakerConfirmed;
    audit(db, 'owner', 'payment_confirmed', { id: session.payment_id, speakerConfirmed }, clock());
    if (session.context.tier !== 1) {
      const now = clock();
      db.prepare("UPDATE payments SET status = 'awaiting_biometric', updated_at = ? WHERE id = ?").run(now, session.payment_id);
      audit(db, 'system', 'biometric_mock_requested', { id: session.payment_id }, now);
      session.challenge = null;
      return reply(session, transcript, 'AWAITING_BIOMETRIC', 'biometric_prompt');
    }
    return settlePayment(session, transcript, emitted);
  }

  function settlePayment(session, transcript, emitted) {
    const result = executePayment(db, session.payment_id, clock(), session.context.mockId, settings.policyEscalation);
    if (result.status !== 'executed') {
      session.challenge = null;
      session.context = {};
      return reply(session, transcript, 'CANCELLED', result.reason ?? 'unexpected');
    }
    session.challenge = null;
    session.context = {};
    emitted.push(['payment_executed', { id: result.payment.id }]);
    return reply(session, transcript, 'DONE', 'receipt', {
      amount: number(session.lang, result.payment.amount_paise / 100), payee: result.payment.payee_name,
      balance: number(session.lang, result.balancePaise / 100),
    }, true);
  }

  function advancePending(session, transcript, emitted) {
    if (!waitingStates.has(session.state)) return null;
    if (settings.speakerVerifyMode === 'on' && confirmedStates.has(session.state) && session.context.speakerConfirmed !== true) {
      return finish(session, transcript, 'denied', 'voice_check_required', 'voice_check_required', emitted);
    }
    if (clock() < session.step_expires_at) return null;
    if (session.state === 'COOLING') return settlePayment(session, transcript, emitted);
    return finish(session, transcript, 'expired', 'step_timeout', 'step_timeout', emitted);
  }

  const process = db.transaction((sessionId, transcript, recognizedLang, verification, quickCooling, emitted) => {
    const now = clock();
    const initial = readSession(db, sessionId);
    const session = initial ?? fresh(recognizedLang ?? preferred(), now);
    if (matchesPhrase(transcript, 'freeze')) {
      if (!waitingStates.has(session.state)) session.lang = recognizedLang ?? session.lang;
      setFrozen(db, true, 'owner', 'not_me', now);
      emitted.push(['wallet_frozen', { frozen: true }], ['alert', { type: 'not_me' }]);
      if (waitingStates.has(session.state)) return finish(session, transcript, 'cancelled', 'not_me', 'frozen_spoken', emitted);
      return reply(session, transcript, 'CANCELLED', 'frozen_spoken');
    }

    const isWaiting = waitingStates.has(session.state);
    if (isWaiting && session.state !== 'COOLING' && now >= session.step_expires_at) {
      return advancePending(session, transcript, emitted);
    }
    if (isWaiting && matchesPhrase(transcript, 'cancel', true)) {
      return finish(session, transcript, 'cancelled', 'payment_cancelled', 'payment_cancelled', emitted);
    }
    if (settings.speakerVerifyMode === 'on') {
      const gate = checkSpeaker(db, session.id, verification, settings, now);
      if (gate.lockedNow) emitted.push(['alert', { type: 'speaker_lockout' }]);
      if (gate.code === 'speaker_locked') {
        if (isWaiting) finish(session, transcript, 'denied', gate.code, gate.code, emitted);
        else session.lang = recognizedLang ?? session.lang;
        return reply(session, transcript, 'LOCKED', gate.code);
      }
      if (gate.code === 'speaker_mismatch') {
        if (isWaiting) return response(session, transcript, { key: gate.code, expectsReply: true });
        session.lang = recognizedLang ?? session.lang;
        return reply(session, transcript, 'IDLE', gate.code, {}, true);
      }
      if (gate.code) {
        const lang = isWaiting ? session.lang : recognizedLang ?? session.lang;
        const balance = matchesPhrase(transcript, 'check_balance');
        const help = matchesPhrase(transcript, 'help');
        if (balance || help) {
          const key = balance ? 'balance_spoken' : 'help_spoken';
          return response({ ...session, lang }, transcript, {
            key, vars: { balance: number(lang, walletRow(db).balance_paise / 100) }, expectsReply: true,
          });
        }
        if (!isWaiting) {
          session.lang = lang;
          session.payment_id = null;
          return finish(session, transcript, 'denied', gate.code);
        }
        return response(session, transcript, { key: gate.code, expectsReply: true });
      }
    }

    if (isWaiting) {
      const advanced = advancePending(session, transcript, emitted);
      if (advanced) return advanced;
      if (matchesPhrase(transcript, 'repeat')) return response(session, transcript, session.last);
      if (session.state === 'CONFIRMING') return confirm(session, transcript, emitted, verification);
      if (session.state !== 'DISAMBIGUATING') return response(session, transcript, session.last);
      const candidates = session.context.candidates;
      const choice = choosePayee(transcript, candidates);
      if (!choice) return disambiguate(session, transcript, candidates);
      audit(db, 'owner', 'payee_chosen', { payeeId: choice.id }, now);
      const payee = payees(db).find(item => item.id === choice.id);
      if (!payee) return finish(session, transcript, 'denied', 'policy_changed');
      return startPayment(session, transcript, session.context.amountRupees, payee, undefined, session.context.quickCooling);
    }

    if (matchesPhrase(transcript, 'repeat') && session.last) return response(session, transcript, session.last);
    session.lang = recognizedLang ?? session.lang;
    session.payment_id = null;
    session.challenge = null;
    session.context = {};
    const intent = parseIntent({ transcript, lang: session.lang });
    if (intent.intent === 'pay') {
      const candidates = resolvePayee(intent.payee_name, payees(db));
      if (candidates.length > 1) {
        session.context = { amountRupees: intent.amount_rupees, quickCooling, candidates: candidates.map(({ id, display_name }) => ({ id, display_name })) };
        audit(db, 'system', 'payee_disambiguation', { candidateCount: candidates.length }, now);
        return disambiguate(session, transcript, candidates);
      }
      return startPayment(session, transcript, intent.amount_rupees, candidates[0], intent.payee_name, quickCooling);
    }
    if (intent.intent === 'check_balance') {
      return reply(session, transcript, 'IDLE', 'balance_spoken', { balance: number(session.lang, walletRow(db).balance_paise / 100) }, true);
    }
    if (intent.intent === 'last_payments') {
      const rows = db.prepare("SELECT payee_name, amount_paise FROM payments WHERE status = 'executed' ORDER BY executed_at DESC, rowid DESC LIMIT 3").all();
      const items = rows.map(row => translate(session.lang, 'last_payment_item', {
        payee: row.payee_name, amount: number(session.lang, row.amount_paise / 100),
      }));
      return reply(session, transcript, 'IDLE', rows.length ? 'recent_payments_spoken' : 'no_payments_spoken', { items: items.join(' ') }, true);
    }
    if (intent.intent === 'help') return reply(session, transcript, 'IDLE', 'help_spoken', {}, true);
    if (intent.intent === 'cancel') return reply(session, transcript, 'CANCELLED', 'nothing_pending');
    if (intent.intent === 'repeat') return reply(session, transcript, 'IDLE', 'nothing_to_repeat', {}, true);
    return reply(session, transcript, 'IDLE', 'unknown_intent', {}, true);
  });

  const cancelled = db.transaction((sessionId, emitted) => {
    const now = clock();
    const session = readSession(db, sessionId) ?? fresh(preferred(), now);
    return waitingStates.has(session.state) ? finish(session, '', 'cancelled', 'payment_cancelled', 'payment_cancelled', emitted)
      : reply(session, '', 'CANCELLED', 'nothing_pending');
  });

  const status = db.transaction((sessionId, emitted) => {
    const session = readSession(db, sessionId);
    if (!session) return null;
    return advancePending(session, '', emitted) ?? response(session, '', session.last ?? { key: 'tap_speak' });
  });

  const biometric = db.transaction((sessionId, emitted) => {
    const session = readSession(db, sessionId);
    if (session?.state !== 'AWAITING_BIOMETRIC') return null;
    const advanced = advancePending(session, '', emitted);
    if (advanced) return advanced;
    const now = clock();
    const wallet = walletRow(db);
    if (wallet.locked_until > now || wallet.frozen) {
      return finish(session, '', 'denied', wallet.frozen ? 'wallet_frozen' : 'speaker_locked');
    }
    // A shipped wallet would verify this action with platform biometrics.
    audit(db, 'owner', 'biometric_mock_completed', { id: session.payment_id }, now);
    if (session.context.tier === 2) return settlePayment(session, '', emitted);

    const approval = db.prepare("INSERT INTO approvals (payment_id, status) VALUES (?, 'pending')").run(session.payment_id);
    db.prepare("UPDATE payments SET status = 'awaiting_guardian', updated_at = ? WHERE id = ?").run(now, session.payment_id);
    audit(db, 'system', 'guardian_approval_requested', { id: session.payment_id }, now);
    alertGuardian(db, 'guardian_needed', 'alert_guardian_needed', now);
    emitted.push(['approval_needed', { id: approval.lastInsertRowid }], ['alert', { type: 'guardian_needed' }]);
    return reply(session, '', 'AWAITING_GUARDIAN', 'guardian_requested', {}, true);
  });

  const approve = db.transaction((id, decision, emitted) => {
    const now = clock();
    const pending = db.prepare(`
      SELECT approvals.payment_id, sessions.id AS sessionId FROM approvals
      JOIN sessions ON sessions.payment_id = approvals.payment_id
      WHERE approvals.id = ? AND approvals.status = 'pending' AND sessions.state = 'AWAITING_GUARDIAN'
    `).get(id);
    if (!pending) return false;
    const session = readSession(db, pending.sessionId);
    if (advancePending(session, '', emitted)) return false;

    const status = decision === 'approve' ? 'approved' : 'denied';
    db.prepare('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?').run(status, now, id);
    audit(db, 'guardian', 'guardian_' + status, { id: pending.payment_id, approvalId: id }, now);
    emitted.push(['approval_changed', { paymentId: pending.payment_id }]);
    if (status === 'denied') {
      finish(session, '', 'denied', 'guardian_denied');
    } else {
      const seconds = session.context.quickCooling ? Math.min(settings.coolingSeconds, 3) : settings.coolingSeconds;
      db.prepare("UPDATE payments SET status = 'cooling', updated_at = ? WHERE id = ?").run(now, session.payment_id);
      audit(db, 'system', 'cooling_started', { id: session.payment_id, seconds }, now);
      reply(session, '', 'COOLING', 'cooling_started', { seconds: number(session.lang, seconds) }, true, now + seconds * 1000);
    }
    return true;
  });

  const sweep = db.transaction(emitted => {
    const rows = db.prepare(`
      SELECT id FROM sessions WHERE step_expires_at <= ? AND state IN
      ('DISAMBIGUATING','CONFIRMING','AWAITING_BIOMETRIC','AWAITING_GUARDIAN','COOLING')
      ORDER BY step_expires_at, id
    `).all(clock());
    for (const { id } of rows) advancePending(readSession(db, id), '', emitted);
  });

  function commit(transaction, ...args) {
    const emitted = [];
    const result = transaction.immediate(...args, emitted);
    for (const [name, data] of emitted) events.emit(name, data);
    return result;
  }

  return {
    turn: (sessionId, transcript, lang, verification, quickCooling) => commit(process, sessionId, transcript, lang, verification, quickCooling),
    cancel: sessionId => commit(cancelled, sessionId),
    status: sessionId => commit(status, sessionId),
    biometric: sessionId => commit(biometric, sessionId),
    approve: (id, decision) => commit(approve, id, decision),
    sweep: () => commit(sweep),
    approvals: () => db.prepare(`
      SELECT a.id, p.id AS paymentId, p.payee_name AS payeeName, p.amount_paise AS amountPaise, p.updated_at AS requestedAt
      FROM approvals a JOIN payments p ON p.id = a.payment_id
      JOIN sessions s ON s.payment_id = p.id
      WHERE a.status = 'pending' AND s.state = 'AWAITING_GUARDIAN' AND s.step_expires_at > ?
      ORDER BY p.updated_at, a.id
    `).all(clock()),
    language: sessionId => readSession(db, sessionId)?.lang ?? preferred(),
  };
}
