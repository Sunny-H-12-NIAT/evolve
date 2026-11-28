import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

test('health responds and demo data survives a second seed', async () => {
  const { createApp } = await import('../index.js');
  const { openDb } = await import('../db.js');
  const { seedDemo } = await import('../seed.js');
  const { config } = await import('../config.js');
  const db = openDb(':memory:');
  const app = createApp({ db, settings: { ...config, demoMode: true } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/health');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    const appConfig = await fetch('http://127.0.0.1:' + server.address().port + '/api/app');
    assert.equal((await appConfig.json()).lang, 'en');
    assert.equal(db.prepare('SELECT balance_paise FROM wallet').pluck().get(), 300000);
    assert.equal(db.prepare('SELECT count(*) FROM payees').pluck().get(), 4);
    seedDemo(db);
    assert.equal(db.prepare('SELECT count(*) FROM ledger').pluck().get(), 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('English replaces the legacy seed language while a guardian preference survives upgrades', async () => {
  const { openDb } = await import('../db.js');
  const { initializeWallet } = await import('../seed.js');
  const { config } = await import('../config.js');
  for (const customized of [false, true]) {
    const db = openDb(':memory:');
    try {
      db.prepare("INSERT INTO wallet VALUES (1, 300000, 500000, 300000, 50000, 200000, 0, 'te', NULL)").run();
      if (customized) {
        db.prepare("INSERT INTO audit_log (ts, actor, action, details_json) VALUES (?, 'guardian', 'limits_updated', ?)")
          .run(Date.now(), '{"preferredLanguage":"te"}');
      }
      initializeWallet(db, { ...config, demoMode: true });
      const readLanguage = db.prepare('SELECT preferred_language FROM wallet').pluck();
      assert.equal(readLanguage.get(), customized ? 'te' : 'en');
      db.prepare("UPDATE wallet SET preferred_language = 'te'").run();
      initializeWallet(db, { ...config, demoMode: true });
      assert.equal(readLanguage.get(), 'te');
    } finally {
      db.close();
    }
  }
});
