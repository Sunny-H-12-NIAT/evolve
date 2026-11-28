import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config } from './config.js';
import { openDb } from './db.js';
import { initializeWallet } from './seed.js';
import { dictionaries, languages, translate } from './core/i18n.js';
import { createEvents } from './routes/events.js';
import { guardianRouter } from './routes/guardian.js';
import { voiceRouter } from './routes/voice.js';
import { createSpeakerClient } from './adapters/speaker/client.js';

export function createApp({ settings = config, db = openDb(), now = Date.now, fetchSpeech = fetch, fetchSpeaker = fetch } = {}) {
  initializeWallet(db, settings);
  const app = express();
  const events = createEvents();
  const speaker = createSpeakerClient(settings, fetchSpeaker);
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(helmet({ contentSecurityPolicy: { directives: {
    upgradeInsecureRequests: null, styleSrc: ["'self'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com'],
    mediaSrc: ["'self'", 'data:'],
  } } }));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rateLimit({
    windowMs: 60_000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (req, res) => sendError(req, res, 429, 'rate_limited'),
  }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/api/i18n/:lang', (req, res) => {
    const dictionary = dictionaries[req.params.lang];
    if (!Object.hasOwn(dictionaries, req.params.lang)) return sendError(req, res, 404, 'not_found');
    res.json(dictionary);
  });
  app.get('/api/app', (_req, res) => {
    const lang = db.prepare('SELECT preferred_language FROM wallet WHERE id = 1').pluck().get();
    res.json({ lang, demo: settings.demoMode, stt: settings.sttProvider });
  });
  app.use('/api', guardianRouter(db, settings, sendError, events, speaker));
  app.use('/api/voice', voiceRouter(db, settings, sendError, events, now, fetchSpeech, speaker));
  app.get('/', (_req, res) => res.redirect('/user/'));
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));
  app.use((req, res) => sendError(req, res, 404, 'not_found'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 400 || error.status === 413) return sendError(req, res, error.status, 'invalid_request');
    return sendError(req, res, 500, 'unexpected');
  });
  return app;
}

export function sendError(req, res, status, code, preferredLanguage) {
  const hint = req.get('Accept-Language')?.slice(0, 2);
  const lang = preferredLanguage ?? (languages.includes(hint) ? hint : 'en');
  return res.status(status).json({ error: code, speakText: translate(lang, code), lang });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  createApp().listen(config.port, () => console.log('Evolve listening on http://localhost:' + config.port));
}
