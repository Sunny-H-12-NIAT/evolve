import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { languages } from '../core/i18n.js';
import { defaultWalletLanguage, demoPayees } from '../seed.js';
import { enrollmentRouter } from './enroll.js';
import { payees, setFrozen, topUp, walletRow, walletView } from './wallet.js';

const cookieName = 'evolve_guardian';
const lifetime = 8 * 60 * 60 * 1000;
const pinSchema = z.strictObject({ pin: z.string().regex(/^\d{4,12}$/) });
const rupees = z.number().int().min(1).max(100000);
const topUpSchema = z.strictObject({ rupees });
const freezeSchema = z.strictObject({ frozen: z.boolean() });
const emptySchema = z.strictObject({});
const decisionSchema = z.strictObject({ decision: z.enum(['approve', 'deny']) });
const payeeSchema = z.strictObject({
  name: z.string().trim().min(1).max(80), nicknames: z.array(z.string().trim().min(1).max(80)).max(16),
  trusted: z.boolean(), mock_id: z.string().trim().min(1).max(100),
});
const limitsSchema = z.strictObject({
  perPaymentCapRupees: rupees, dailyLimitRupees: rupees, tier1MaxRupees: rupees, tier2MaxRupees: rupees,
  preferredLanguage: z.enum(languages),
}).refine(limits => limits.tier1MaxRupees <= limits.tier2MaxRupees && limits.tier2MaxRupees <= limits.perPaymentCapRupees);
const idSchema = z.coerce.number().int().positive();

function sign(settings, value) {
  return createHmac('sha256', settings.sessionSecret).update(value).digest('hex');
}

function equal(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function guardianRouter(db, settings, sendError, events, speaker, voice) {
  const r = Router();
  const requireAuth = (req, res, next) => {
    const raw = (req.headers.cookie ?? '').split('; ').find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    const match = raw?.match(/^(\d{13})\.([a-f0-9]{64})$/);
    if (!match || Number(match[1]) <= Date.now() || !equal(sign(settings, match[1]), match[2])) {
      return sendError(req, res, 401, 'guardian_login_required');
    }
    next();
  };
  const body = (schema, handler) => (req, res) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return sendError(req, res, 400, 'invalid_request');
    return handler(parsed.data, req, res);
  };

  r.post('/guardian/login', rateLimit({
    windowMs: 60_000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false, skipSuccessfulRequests: true,
    handler: (req, res) => sendError(req, res, 429, 'rate_limited'),
  }), body(pinSchema, ({ pin }, req, res) => {
    if (!equal(sign(settings, pin), sign(settings, settings.guardianPin))) return sendError(req, res, 401, 'guardian_wrong_pin');
    const expiry = String(Date.now() + lifetime);
    res.cookie(cookieName, expiry + '.' + sign(settings, expiry), {
      httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: lifetime, path: '/api',
    });
    res.json({ ok: true });
  }));

  r.get('/wallet', requireAuth, (_req, res) => res.json(walletView(db)));
  r.use('/enroll', requireAuth, enrollmentRouter(db, speaker, sendError));
  r.use('/guardian', requireAuth);
  r.post('/guardian/topup', body(topUpSchema, ({ rupees }, req, res) => {
    const wallet = topUp(db, rupees);
    return wallet ? res.json(wallet) : sendError(req, res, 400, 'invalid_request');
  }));

  r.get('/guardian/payees', (_req, res) => res.json(payees(db)));
  r.post('/guardian/payees', body(payeeSchema, (data, _req, res) => {
    const id = db.transaction(() => {
      const result = db.prepare('INSERT INTO payees (display_name, nicknames_json, mock_id, trusted, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(data.name, JSON.stringify(data.nicknames), data.mock_id, Number(data.trusted), Date.now());
      audit(db, 'guardian', 'payee_added', { id: result.lastInsertRowid });
      return result.lastInsertRowid;
    })();
    res.status(201).json({ id });
  }));
  r.put('/guardian/payees/:id', body(payeeSchema, (data, req, res) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) return sendError(req, res, 400, 'invalid_request');
    const changed = db.transaction(() => {
      const result = db.prepare('UPDATE payees SET display_name = ?, nicknames_json = ?, mock_id = ?, trusted = ? WHERE id = ? AND deleted_at IS NULL')
        .run(data.name, JSON.stringify(data.nicknames), data.mock_id, Number(data.trusted), id.data);
      if (result.changes) audit(db, 'guardian', 'payee_updated', { id: id.data });
      return result.changes;
    })();
    return changed ? res.json({ id: id.data }) : sendError(req, res, 404, 'not_found');
  }));
  r.delete('/guardian/payees/:id', (req, res) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) return sendError(req, res, 400, 'invalid_request');
    const changed = db.transaction(() => {
      const result = db.prepare('UPDATE payees SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), id.data);
      if (result.changes) audit(db, 'guardian', 'payee_removed', { id: id.data });
      return result.changes;
    })();
    return changed ? res.status(204).end() : sendError(req, res, 404, 'not_found');
  });

  r.post('/guardian/limits', body(limitsSchema, (data, _req, res) => {
    db.transaction(() => {
      db.prepare('UPDATE wallet SET per_payment_cap_paise = ?, daily_limit_paise = ?, tier1_max_paise = ?, tier2_max_paise = ?, preferred_language = ? WHERE id = 1')
        .run(data.perPaymentCapRupees * 100, data.dailyLimitRupees * 100, data.tier1MaxRupees * 100, data.tier2MaxRupees * 100, data.preferredLanguage);
      audit(db, 'guardian', 'limits_updated', data);
    })();
    res.json(walletView(db));
  }));
  r.post('/guardian/freeze', body(freezeSchema, ({ frozen }, _req, res) => {
    const wallet = setFrozen(db, frozen, 'guardian');
    if (frozen) events.emit('wallet_frozen', { frozen });
    return res.json(wallet);
  }));
  r.get('/guardian/activity', (_req, res) => res.json({
    ledger: db.prepare('SELECT * FROM ledger ORDER BY id DESC LIMIT 50').all(),
    audit: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 50').all(),
    alerts: db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT 50').all(),
  }));
  r.get('/guardian/events', (_req, res) => events.subscribe(res));
  r.get('/guardian/approvals', (_req, res) => res.json(voice.approvals()));
  r.post('/guardian/approvals/:id', body(decisionSchema, ({ decision }, req, res) => {
    const id = idSchema.safeParse(req.params.id);
    if (!id.success) return sendError(req, res, 400, 'invalid_request');
    if (!voice.approve(id.data, decision)) return sendError(req, res, 409, 'approval_inactive');
    return res.json({ ok: true });
  }));

  if (settings.demoMode) {
    r.post('/guardian/demo-reset', body(emptySchema, (_data, _req, res) => {
      db.transaction(() => {
        const now = Date.now();
        const pending = db.prepare("SELECT id FROM payments WHERE status NOT IN ('executed', 'denied', 'cancelled', 'expired')").all();
        for (const { id } of pending) audit(db, 'guardian', 'payment_cancelled', { id }, now);
        db.prepare('DELETE FROM approvals').run();
        db.prepare('DELETE FROM sessions').run();
        db.prepare('DELETE FROM ledger').run();
        db.prepare('DELETE FROM payments').run();
        db.prepare('DELETE FROM payees').run();
        db.prepare('DELETE FROM alerts').run();
        db.prepare('UPDATE wallet SET balance_paise = 300000, per_payment_cap_paise = 500000, daily_limit_paise = 300000, tier1_max_paise = 50000, tier2_max_paise = 200000, frozen = 0, preferred_language = ?, locked_until = NULL')
          .run(defaultWalletLanguage);
        const insert = db.prepare('INSERT INTO payees (display_name, nicknames_json, mock_id, trusted, created_at) VALUES (?, ?, ?, ?, ?)');
        for (const [name, nicknames, mockId, trusted] of demoPayees) insert.run(name, JSON.stringify(nicknames), mockId, trusted, now);
        db.prepare("INSERT INTO ledger (type, amount_paise, balance_after_paise, created_at) VALUES ('topup', ?, ?, ?)")
          .run(walletRow(db).balance_paise, 300000, now);
        audit(db, 'guardian', 'demo_reset', {}, now);
      }).immediate();
      res.json(walletView(db));
    }));
  }
  return r;
}
