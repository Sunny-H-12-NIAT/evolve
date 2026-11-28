import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { config } from '../config.js';
import { openDb } from '../db.js';
import { createApp } from '../index.js';
import { encodeWav } from '../../public/shared/wav.js';

test('guardian-only enrollment validates uploads and saves sample metadata after the service finishes', async t => {
  const db = openDb(':memory:');
  let count = 0;
  const app = createApp({
    db, settings: { ...config, demoMode: true, guardianPin: '1234' },
    fetchSpeaker: async (rawUrl, request) => {
      const { pathname } = new URL(rawUrl);
      if (pathname === '/enroll/finish') {
        return count < 5 ? new Response(null, { status: 409 }) : Response.json({ count });
      }
      if (pathname === '/health') return Response.json({ count, enrolled: false });
      assert.equal(pathname, '/enroll/sample');
      assert.equal(request.headers['Content-Type'], 'audio/wav');
      assert.equal(request.body.toString('ascii', 0, 4), 'RIFF');
      return Response.json({ count: ++count });
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });

  const api = (path, options) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, options);
  assert.equal((await api('/enroll/status')).status, 401);
  const login = await api('/guardian/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"pin":"1234"}' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const finish = () => api('/enroll/finish', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
  assert.equal((await finish()).status, 409);
  for (let i = 0; i < 5; i++) {
    const data = new FormData();
    data.set('audio', encodeWav(new Float32Array(16000).fill(.1)), 'sample.wav');
    const response = await api('/enroll/sample', { method: 'POST', headers: { Cookie: cookie }, body: data });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { count: i + 1 });
  }
  const response = await finish();
  assert.equal(response.status, 200);
  assert.equal(db.prepare('SELECT sample_count FROM voiceprint_meta').pluck().get(), 5);
  assert.equal(db.prepare("SELECT count(*) FROM audit_log WHERE action = 'speaker_enrolled'").pluck().get(), 1);
});
