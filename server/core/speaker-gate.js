import { alertGuardian, audit } from './audit.js';

const failureWindow = 10 * 60_000;

export function checkSpeaker(db, sessionId, verification, settings, now) {
  const lockedUntil = db.prepare('SELECT locked_until FROM wallet WHERE id = 1').pluck().get();
  if (lockedUntil > now) return { code: 'speaker_locked' };

  if (verification === 'accepted') {
    const last = db.prepare("SELECT action FROM audit_log WHERE action IN ('speaker_rejected', 'speaker_verified') ORDER BY id DESC LIMIT 1").pluck().get();
    if (last === 'speaker_rejected') {
      db.prepare('UPDATE sessions SET speaker_fail_count = 0 WHERE speaker_fail_count <> 0').run();
      audit(db, 'system', 'speaker_verified', {}, now);
    }
    return {};
  }
  if (verification === 'not_enrolled') return { code: 'voice_enrollment_required' };
  if (verification !== 'rejected') return { code: 'voice_verification_unavailable' };

  audit(db, 'system', 'speaker_rejected', { sessionId }, now);
  const count = db.prepare(`
    SELECT count(*) FROM audit_log WHERE action = 'speaker_rejected' AND ts > ?
    AND id > COALESCE((SELECT max(id) FROM audit_log WHERE action IN ('speaker_verified','speaker_lockout','demo_reset','speaker_enrolled')), 0)
  `).pluck().get(now - failureWindow);
  db.prepare('UPDATE sessions SET speaker_fail_count = ? WHERE id = ?').run(count, sessionId);
  if (count < settings.lockoutFails) return { code: 'speaker_mismatch' };

  const until = now + settings.lockoutMinutes * 60_000;
  db.prepare('UPDATE wallet SET locked_until = ? WHERE id = 1').run(until);
  audit(db, 'system', 'speaker_lockout', { until }, now);
  alertGuardian(db, 'speaker_lockout', 'alert_speaker_lockout', now);
  return { code: 'speaker_locked', lockedNow: true };
}
