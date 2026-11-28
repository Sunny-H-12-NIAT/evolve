import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import { transcribeMock } from '../adapters/stt/mock.js';
import { transcribeSarvam } from '../adapters/stt/sarvam.js';
import { speakBrowser } from '../adapters/tts/browser.js';
import { speakSarvam } from '../adapters/tts/sarvam.js';
import { matchesPhrase } from '../core/lexicon.js';
import { wavDuration } from '../core/wav.js';

const sessionSchema = z.strictObject({ sessionId: z.uuid() });
const turnSchema = z.strictObject({
  sessionId: z.uuid().optional(), text: z.string().trim().min(1).max(600).optional(), quickCooling: z.literal('true').optional(),
});
const statusSchema = sessionSchema.extend({
  previousState: z.enum(['DISAMBIGUATING', 'CONFIRMING', 'AWAITING_BIOMETRIC', 'AWAITING_GUARDIAN', 'COOLING']).optional(),
});

export function voiceRouter(settings, sendError, fetchSpeech, speaker, engine) {
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: {
    fileSize: 2 * 1024 * 1024, files: 1, fields: 3, fieldSize: 3000, parts: 5,
  } }).single('audio');

  const spokenError = (req, res, status, code) => sendError(req, res, status, code, engine.language(req.body?.sessionId));
  async function speak(res, result) {
    const message = { text: result.speakText, lang: result.lang };
    const audio = settings.ttsProvider === 'sarvam' ? await speakSarvam(message, settings, fetchSpeech) : await speakBrowser(message);
    return res.json(audio.audioBase64 ? { ...result, speakAudio: audio.audioBase64 } : result);
  }
  r.use(rateLimit({
    windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (req, res) => spokenError(req, res, 429, 'rate_limited'),
  }));
  r.post('/turn', (req, res, next) => {
    if (!req.is('multipart/form-data')) return spokenError(req, res, 400, 'invalid_request');
    upload(req, res, error => {
      if (error instanceof multer.MulterError) return spokenError(req, res, 400, 'invalid_request');
      if (error) return spokenError(req, res, 400, 'could_not_hear');
      next();
    });
  }, async (req, res) => {
    const parsed = turnSchema.safeParse(req.body);
    if (!parsed.success || !!parsed.data.text === !!req.file) return spokenError(req, res, 400, 'invalid_request');
    const { sessionId, text, quickCooling } = parsed.data;
    const languageHint = engine.language(sessionId);
    if (text && settings.sttProvider !== 'mock') return spokenError(req, res, 400, 'invalid_request');
    if (quickCooling && (!text || !settings.demoMode)) return spokenError(req, res, 400, 'invalid_request');
    const wavBuffer = req.file?.buffer;
    if (wavBuffer) {
      const length = wavDuration(wavBuffer);
      if (length === null || length > 10) return spokenError(req, res, 400, 'invalid_audio');
    }
    const result = settings.sttProvider === 'sarvam'
      ? await transcribeSarvam({ wavBuffer, languageHint }, settings, fetchSpeech)
      : await transcribeMock({ text, languageHint });
    if (!result?.text) return spokenError(req, res, 503, 'could_not_hear');
    let verification = 'accepted';
    if (settings.speakerVerifyMode === 'on' && !matchesPhrase(result.text, 'freeze')) {
      verification = wavBuffer ? await speaker.verify(wavBuffer) : 'unavailable';
    }
    return speak(res, engine.turn(sessionId, result.text, result.lang, verification, !!quickCooling));
  });
  r.get('/status', async (req, res) => {
    const parsed = statusSchema.safeParse(req.query);
    if (!parsed.success) return spokenError(req, res, 400, 'invalid_request');
    const result = engine.status(parsed.data.sessionId);
    if (!result) return spokenError(req, res, 404, 'not_found');
    if (parsed.data.previousState && parsed.data.previousState !== result.state) return speak(res, result);
    return res.json(result);
  });
  r.post('/biometric-mock', async (req, res) => {
    const parsed = sessionSchema.safeParse(req.body);
    if (!parsed.success) return spokenError(req, res, 400, 'invalid_request');
    const result = engine.biometric(parsed.data.sessionId);
    return result ? speak(res, result) : spokenError(req, res, 409, 'biometric_not_pending');
  });
  r.post('/cancel', async (req, res) => {
    const parsed = sessionSchema.safeParse(req.body);
    if (!parsed.success) return spokenError(req, res, 400, 'invalid_request');
    return speak(res, engine.cancel(parsed.data.sessionId));
  });
  return r;
}
