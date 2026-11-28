export function audit(db, actor, action, details = {}, now = Date.now()) {
  db.prepare('INSERT INTO audit_log (ts, actor, action, details_json) VALUES (?, ?, ?, ?)')
    .run(now, actor, action, JSON.stringify(details));
}

export function alertGuardian(db, type, message, now = Date.now()) {
  db.prepare('INSERT INTO alerts (type, message, created_at) VALUES (?, ?, ?)').run(type, message, now);
}
