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
    assert.equal(db.prepare('SELECT balance_paise FROM wallet').pluck().get(), 300000);
    assert.equal(db.prepare('SELECT count(*) FROM payees').pluck().get(), 4);
    seedDemo(db);
    assert.equal(db.prepare('SELECT count(*) FROM ledger').pluck().get(), 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});
