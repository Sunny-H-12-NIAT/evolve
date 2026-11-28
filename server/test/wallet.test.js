import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { config } from '../config.js';
import { openDb } from '../db.js';
import { createApp } from '../index.js';
import { executePayment } from '../routes/wallet.js';

async function fixture(t, settings = {}) {
  const db = openDb(':memory:');
  const server = createApp({ db, settings: { ...config, demoMode: true, guardianPin: '1234', ...settings } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const request = (path, options = {}) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, options);
  return { db, request };
}

const post = (data, cookie) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
  body: JSON.stringify(data),
});

test('wallet and top-ups require guardian login and validate whole rupees', async t => {
  const { db, request } = await fixture(t);
  assert.equal((await request('/wallet')).status, 401);
  assert.equal((await request('/guardian/login', post({ pin: '9876' }))).status, 401);
  const login = await request('/guardian/login', post({ pin: '1234' }));
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(';')[0];
  for (const rupees of [0, -1, 1.5, 100001, '500']) {
    assert.equal((await request('/guardian/topup', post({ rupees }, cookie))).status, 400);
  }
  assert.equal((await request('/guardian/topup', post({ rupees: 100, explain: 'extra' }, cookie))).status, 400);
  const toppedUp = await request('/guardian/topup', post({ rupees: 100 }, cookie));
  assert.equal(toppedUp.status, 200);
  assert.equal((await toppedUp.json()).balancePaise, 310000);
  assert.equal(db.prepare("SELECT count(*) FROM audit_log WHERE action = 'topup'").pluck().get(), 2);
});

test('atomic debits cannot overdraw, and the winning payment cannot debit twice', async t => {
  const { db } = await fixture(t);
  db.prepare('UPDATE wallet SET balance_paise = 50000').run();
  const ids = [randomUUID(), randomUUID()];
  const now = Date.now();
  for (const id of ids) {
    db.prepare(`INSERT INTO payments (id, payee_id, payee_name, amount_paise, status, tier, required_steps_json, created_at, updated_at)
      VALUES (?, 1, 'Nikhil Reddy', 40000, 'awaiting_confirm', 1, '[]', ?, ?)`).run(id, now, now);
  }
  const results = await Promise.all(ids.map(id => new Promise(resolve => setImmediate(() => resolve(executePayment(db, id, now))))));
  assert.equal(results.filter(result => result.status === 'executed').length, 1);
  assert.equal(results.find(result => result.status === 'denied').reason, 'insufficient_balance');
  const winner = results[0].status === 'executed' ? ids[0] : ids[1];
  assert.equal(executePayment(db, winner, now).status, 'executed');
  assert.equal(db.prepare('SELECT balance_paise FROM wallet').pluck().get(), 10000);
  assert.equal(db.prepare("SELECT count(*) FROM ledger WHERE type = 'debit'").pluck().get(), 1);
});

test('guardian edits payees and limits and can restore a frozen wallet', async t => {
  const { request } = await fixture(t);
  const login = await request('/guardian/login', post({ pin: '1234' }));
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const add = await request('/guardian/payees', post({ name: 'Asha', nicknames: ['आशा'], trusted: true, mock_id: 'asha' }, cookie));
  assert.equal(add.status, 201);
  const { id } = await add.json();
  const update = { ...post({ name: 'Asha Devi', nicknames: [], trusted: false, mock_id: 'asha' }, cookie), method: 'PUT' };
  assert.equal((await request('/guardian/payees/' + id, update)).status, 200);
  assert.equal((await request('/guardian/payees/' + id, { method: 'DELETE', headers: { Cookie: cookie } })).status, 204);
  const limits = { perPaymentCapRupees: 1000, dailyLimitRupees: 3000, tier1MaxRupees: 400, tier2MaxRupees: 1100, preferredLanguage: 'hi' };
  assert.equal((await request('/guardian/limits', post(limits, cookie))).status, 400);
  assert.equal((await request('/guardian/limits', post({ ...limits, tier2MaxRupees: 1000 }, cookie))).status, 200);
  for (const frozen of [true, false]) {
    const response = await request('/guardian/freeze', post({ frozen }, cookie));
    assert.equal((await response.json()).frozen, frozen);
  }
  assert.equal((await (await request('/wallet', { headers: { Cookie: cookie } })).json()).preferredLanguage, 'hi');
  assert.equal((await (await request('/guardian/demo-reset', post({}, cookie))).json()).preferredLanguage, 'en');
});
