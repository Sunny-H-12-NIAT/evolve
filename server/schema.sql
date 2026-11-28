CREATE TABLE IF NOT EXISTS wallet (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  balance_paise INTEGER NOT NULL CHECK (balance_paise >= 0),
  per_payment_cap_paise INTEGER NOT NULL CHECK (per_payment_cap_paise > 0),
  daily_limit_paise INTEGER NOT NULL CHECK (daily_limit_paise > 0),
  tier1_max_paise INTEGER NOT NULL CHECK (tier1_max_paise > 0),
  tier2_max_paise INTEGER NOT NULL CHECK (tier2_max_paise BETWEEN tier1_max_paise AND per_payment_cap_paise),
  frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0, 1)),
  preferred_language TEXT NOT NULL CHECK (preferred_language IN ('en', 'hi', 'te')),
  locked_until INTEGER
);

CREATE TABLE IF NOT EXISTS payees (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL,
  nicknames_json TEXT NOT NULL DEFAULT '[]',
  mock_id TEXT NOT NULL,
  trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  payee_id INTEGER REFERENCES payees(id),
  payee_name TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL CHECK (status IN ('draft', 'awaiting_confirm', 'awaiting_biometric', 'awaiting_guardian', 'cooling', 'executed', 'cancelled', 'denied', 'expired')),
  tier INTEGER NOT NULL CHECK (tier BETWEEN 1 AND 3),
  required_steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  executed_at INTEGER,
  failure_reason TEXT
);
CREATE INDEX IF NOT EXISTS payments_executed_at ON payments(executed_at) WHERE status = 'executed';

CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY,
  payment_id TEXT UNIQUE REFERENCES payments(id),
  type TEXT NOT NULL CHECK (type IN ('topup', 'debit')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  balance_after_paise INTEGER NOT NULL CHECK (balance_after_paise >= 0),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE REFERENCES payments(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied')),
  decided_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  payment_id TEXT REFERENCES payments(id),
  challenge_json TEXT,
  step_expires_at INTEGER NOT NULL,
  lang TEXT NOT NULL,
  speaker_fail_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  last_message_json TEXT
);

CREATE TABLE IF NOT EXISTS voiceprint_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enrolled_at INTEGER NOT NULL,
  sample_count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('speaker_lockout', 'not_me', 'guardian_needed', 'frozen')),
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('owner', 'guardian', 'system')),
  action TEXT NOT NULL,
  details_json TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Audit log is append only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Audit log is append only'); END;
