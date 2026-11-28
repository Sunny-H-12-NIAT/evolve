import { randomUUID } from 'node:crypto';
import { audit } from './audit.js';
import { matchesChallenge, newChallenge } from './challenge.js';
import { locale, translate } from './i18n.js';
import { matchesPhrase } from './lexicon.js';
import { choosePayee, resolvePayee } from './parser.js';
import { evaluate } from './policy.js';
import { checkSpeaker } from './speaker-gate.js';
import { parseIntent } from '../adapters/llm/index.js';
import { dailyTotal, executePayment, payees, setFrozen, walletRow } from '../routes/wallet.js';

const waitingStates = new Set(['DISAMBIGUATING', 'CONFIRMING']);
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
      ui: { headline: translate(session.lang, 'state_' + kind), detail: speakText, showBiometricButton: false },
    };
  };
  const reply = (session, transcript, state, key, vars = {}, expectsReply = false) => {
    const now = clock();
    const deadline = state === session.state && waitingStates.has(state) ? session.step_expires_at : now + settings.stepTimeoutSeconds * 1000;
    Object.assign(session, { state, step_expires_at: deadline, last: { key, vars, expectsReply } });
    db.prepare(`UPDATE sessions SET state = ?, payment_id = ?, challenge_json = ?, step_expires_at = ?, lang = ?,
      context_json = ?, last_message_json = ? WHERE id = ?`).run(state, session.payment_id,
      JSON.stringify(session.challenge), deadline, session.lang, JSON.stringify(session.context), JSON.stringify(session.last), session.id);
    return response(session, transcript, session.last);
  };

  const finish = (session, transcript, status, reason, key = reason) => {
    const now = clock();
    const id = session.payment_id;
    if (id) {
      db.prepare("UPDATE payments SET status = ?, updated_at = ?, failure_reason = ? WHERE id = ? AND status NOT IN (" + terminalStatuses + ")")
        .run(status, now, reason, id);
    }
    audit(db, 'owner', 'payment_' + status, { id, reason }, now);
    session.challenge = null;
    session.context = {};
    return reply(session, transcript, 'CANCELLED', key);
  };

  function startPayment(session, transcript, amountRupees, payee, unknownName) {
    const now = clock();
    const amountPaise = amountRupees * 100;
    const wallet = walletRow(db);
    const decision = evaluate({ amountPaise, payee, wallet, dailyTotalPaiseTodayIST: dailyTotal(db, now) });
    if (!decision.allowed) return finish(session, transcript, 'denied', decision.denyReason);

    const name = payee?.display_name ?? unknownName;
    const id = randomUUID();
    db.prepare(`INSERT INTO payments (id, payee_id, payee_name, amount_paise, status, tier, required_steps_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'awaiting_confirm', ?, ?, ?, ?)`).run(id, payee?.id ?? null, name, amountPaise, decision.tier,
      JSON.stringify(decision.requiredSteps), now, now);
    session.payment_id = id;
    session.challenge = newChallenge(session.lang);
    session.context = { amountRupees, name, tier: decision.tier, mockId: payee?.mock_id };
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

  function confirm(session, transcript, emitted) {
    if (!matchesChallenge(transcript, session.challenge)) {
      audit(db, 'owner', 'challenge_failed', { id: session.payment_id }, clock());
      if (session.challenge.retries) return finish(session, transcript, 'cancelled', 'challenge_failed');
      session.challenge = newChallenge(session.lang, 1);
      session.step_expires_at = clock() + settings.stepTimeoutSeconds * 1000;
      audit(db, 'system', 'payment_challenge', { id: session.payment_id, retry: true }, clock());
      return readback(session, transcript, 'readback_retry');
    }
    audit(db, 'owner', 'payment_confirmed', { id: session.payment_id }, clock());
    if (session.context.tier !== 1) {
      const reason = session.context.tier === 3 ? 'guardian_step_unavailable' : 'biometric_step_unavailable';
      return finish(session, transcript, 'denied', reason);
    }
    const result = executePayment(db, session.payment_id, clock(), session.context.mockId);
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

  const process = db.transaction((sessionId, transcript, recognizedLang, emitted, verification) => {
    const now = clock();
    const initial = readSession(db, sessionId);
    const session = initial ?? fresh(recognizedLang ?? preferred(), now);
    if (matchesPhrase(transcript, 'freeze')) {
      if (!waitingStates.has(session.state)) session.lang = recognizedLang ?? session.lang;
      setFrozen(db, true, 'owner', 'not_me', now);
      emitted.push(['wallet_frozen', { frozen: true }], ['alert', { type: 'not_me' }]);
      if (waitingStates.has(session.state)) return finish(session, transcript, 'cancelled', 'not_me', 'frozen_spoken');
      return reply(session, transcript, 'CANCELLED', 'frozen_spoken');
    }

    if (settings.speakerVerifyMode === 'on') {
      const isWaiting = waitingStates.has(session.state);
      if (isWaiting && matchesPhrase(transcript, 'cancel', true)) {
        return finish(session, transcript, 'cancelled', 'payment_cancelled');
      }
      const gate = checkSpeaker(db, session.id, verification, settings, now);
      if (gate.lockedNow) emitted.push(['alert', { type: 'speaker_lockout' }]);
      if (gate.code === 'speaker_locked') {
        if (isWaiting) finish(session, transcript, 'denied', gate.code);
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

    if (waitingStates.has(session.state)) {
      if (now >= session.step_expires_at) return finish(session, transcript, 'expired', 'step_timeout');
      if (matchesPhrase(transcript, 'cancel', true)) return finish(session, transcript, 'cancelled', 'payment_cancelled');
      if (matchesPhrase(transcript, 'repeat')) return response(session, transcript, session.last);
      if (session.state === 'CONFIRMING') return confirm(session, transcript, emitted);
      const candidates = session.context.candidates;
      const choice = choosePayee(transcript, candidates);
      if (!choice) return disambiguate(session, transcript, candidates);
      audit(db, 'owner', 'payee_chosen', { payeeId: choice.id }, now);
      const payee = payees(db).find(item => item.id === choice.id);
      if (!payee) return finish(session, transcript, 'denied', 'policy_changed');
      return startPayment(session, transcript, session.context.amountRupees, payee);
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
        session.context = { amountRupees: intent.amount_rupees, candidates: candidates.map(({ id, display_name }) => ({ id, display_name })) };
        audit(db, 'system', 'payee_disambiguation', { candidateCount: candidates.length }, now);
        return disambiguate(session, transcript, candidates);
      }
      return startPayment(session, transcript, intent.amount_rupees, candidates[0], intent.payee_name);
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

  const cancelled = db.transaction(sessionId => {
    const now = clock();
    const session = readSession(db, sessionId) ?? fresh(preferred(), now);
    return waitingStates.has(session.state) ? finish(session, '', 'cancelled', 'payment_cancelled')
      : reply(session, '', 'CANCELLED', 'nothing_pending');
  });

  const status = db.transaction(sessionId => {
    const now = clock();
    const session = readSession(db, sessionId);
    if (!session) return null;
    if (waitingStates.has(session.state) && now >= session.step_expires_at) return finish(session, '', 'expired', 'step_timeout');
    return response(session, '', session.last ?? { key: 'tap_speak' });
  });

  return {
    turn(sessionId, transcript, lang, verification) {
      const emitted = [];
      const result = process.immediate(sessionId, transcript, lang, emitted, verification);
      for (const [name, data] of emitted) events.emit(name, data);
      return result;
    },
    cancel: sessionId => cancelled.immediate(sessionId),
    status: sessionId => status.immediate(sessionId),
    language: sessionId => readSession(db, sessionId)?.lang ?? preferred(),
  };
}
