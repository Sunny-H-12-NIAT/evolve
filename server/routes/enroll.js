import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { wavDuration } from '../core/wav.js';

export function enrollmentRouter(db, speaker, sendError) {
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, fields: 0, files: 1, parts: 2 } }).single('audio');
  r.use(rateLimit({
    windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (req, res) => sendError(req, res, 429, 'rate_limited'),
  }));
  r.get('/status', async (req, res) => {
    const { data } = await speaker.health();
    return data ? res.json(data) : sendError(req, res, 503, 'voice_verification_unavailable');
  });
  r.post('/sample', (req, res, next) => {
    if (!req.is('multipart/form-data')) return sendError(req, res, 400, 'invalid_audio');
    upload(req, res, error => error ? sendError(req, res, 400, 'invalid_audio') : next());
  }, async (req, res) => {
    const wav = req.file?.buffer;
    const duration = wav && wavDuration(wav);
    if (!duration || duration < .4 || duration > 10) return sendError(req, res, 400, 'invalid_audio');
    const { data, status } = await speaker.sample(wav);
    if (data) return res.json(data);
    if (status === 409) return sendError(req, res, 409, 'enroll_samples_full');
    if (status === 422) return sendError(req, res, 400, 'invalid_audio');
    return sendError(req, res, 503, 'voice_verification_unavailable');
  });
  r.post('/finish', async (req, res) => {
    if (!z.strictObject({}).safeParse(req.body).success) return sendError(req, res, 400, 'invalid_request');
    const { data, status } = await speaker.finish();
    if (status === 409) return sendError(req, res, 409, 'enroll_need_samples');
    if (!data || data.count < 5) return sendError(req, res, 503, 'voice_verification_unavailable');
    const now = Date.now();
    db.transaction(() => {
      db.prepare(`INSERT INTO voiceprint_meta VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET enrolled_at = excluded.enrolled_at, sample_count = excluded.sample_count`).run(now, data.count);
      audit(db, 'guardian', 'speaker_enrolled', { sampleCount: data.count }, now);
    })();
    return res.json(data);
  });
  return r;
}
