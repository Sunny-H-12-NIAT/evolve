export const demoPayees = [
  ['Nikhil Reddy', ['Nikhil', 'నిఖిల్', 'निखिल'], 'demo-01', 1],
  ['Nikhil Sharma', ['Nikhil Sharma'], 'demo-02', 1],
  ['Ramu Kirana', ['Ramu', 'రాము', 'रामू', 'kirana'], 'demo-03', 1],
  ['Suresh', [], 'demo-04', 0],
];

export function seedDemo(db, now = Date.now()) {
  db.transaction(() => {
    const wallet = db.prepare(`
      INSERT OR IGNORE INTO wallet VALUES (1, 300000, 500000, 300000, 50000, 200000, 0, 'te', NULL)
    `).run();
    if (!wallet.changes) return;
    const insert = db.prepare(`
      INSERT INTO payees (display_name, nicknames_json, mock_id, trusted, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const [name, nicknames, mockId, trusted] of demoPayees) {
      insert.run(name, JSON.stringify(nicknames), mockId, trusted, now);
    }
    db.prepare("INSERT INTO ledger (type, amount_paise, balance_after_paise, created_at) VALUES ('topup', 300000, 300000, ?)").run(now);
    db.prepare("INSERT INTO audit_log (ts, actor, action, details_json) VALUES (?, 'system', 'topup', ?)").run(now, '{"amountPaise":300000}');
  }).immediate();
}

export function initializeWallet(db, settings) {
  if (settings.demoMode) {
    seedDemo(db);
    return;
  }
  db.prepare("INSERT OR IGNORE INTO wallet VALUES (1, 0, 500000, 300000, ?, ?, 0, 'en', NULL)")
    .run(settings.tier1MaxPaise, settings.tier2MaxPaise);
}
