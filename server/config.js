import dotenv from 'dotenv';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

dotenv.config({ quiet: true });

const integer = (value, min, max) => z.coerce.number().int().min(min).max(max).default(value);
const env = z.object({
  PORT: integer(3000, 1, 65535),
  DEMO_MODE: z.enum(['true', 'false']).default('true'),
  GUARDIAN_PIN: z.string().regex(/^\d{4,12}$/).default('1234'),
  SESSION_SECRET: z.string().min(8).default('change-me'),
  STT_PROVIDER: z.enum(['mock', 'sarvam']).default('mock'),
  TTS_PROVIDER: z.enum(['browser', 'sarvam']).default('browser'),
  LLM_PROVIDER: z.literal('rules').default('rules'),
  SPEAKER_URL: z.url().default('http://localhost:8001'),
  SPEAKER_VERIFY_MODE: z.enum(['off', 'mock', 'on']).default('mock'),
  SARVAM_API_KEY: z.string().default(''),
  SARVAM_STT_MODEL: z.string().default('saaras:v4'),
  SARVAM_TTS_MODEL: z.string().default('bulbul:v3'),
  SARVAM_TTS_SPEAKER: z.string().default('shubh'),
  SPEAKER_THRESHOLD: z.coerce.number().min(-1).max(1).default(0.35),
  TIER1_MAX_RUPEES: integer(500, 1, 5000),
  TIER2_MAX_RUPEES: integer(2000, 1, 5000),
  POLICY_ESCALATION: z.enum(['true', 'false']).default('false'),
  COOLING_SECONDS: integer(60, 1, 3600),
  STEP_TIMEOUT_SECONDS: integer(30, 1, 3600),
  LOCKOUT_FAILS: integer(3, 1, 50),
  LOCKOUT_MINUTES: integer(5, 1, 1440),
}).safeParse(process.env);

if (!env.success) throw new Error('Invalid configuration: ' + env.error.issues.map(issue => issue.path.join('.')).join(', '));
const e = env.data;
if (e.TIER1_MAX_RUPEES > e.TIER2_MAX_RUPEES) throw new Error('Tier thresholds are out of order.');

export const config = Object.freeze({
  port: e.PORT, demoMode: e.DEMO_MODE === 'true', guardianPin: e.GUARDIAN_PIN,
  sessionSecret: e.SESSION_SECRET === 'change-me' ? randomBytes(32).toString('hex') : e.SESSION_SECRET,
  sttProvider: e.STT_PROVIDER, ttsProvider: e.TTS_PROVIDER, llmProvider: e.LLM_PROVIDER,
  speakerUrl: e.SPEAKER_URL, speakerVerifyMode: e.SPEAKER_VERIFY_MODE, speakerThreshold: e.SPEAKER_THRESHOLD,
  sarvamApiKey: e.SARVAM_API_KEY, sarvamSttModel: e.SARVAM_STT_MODEL, sarvamTtsModel: e.SARVAM_TTS_MODEL,
  sarvamTtsSpeaker: e.SARVAM_TTS_SPEAKER, tier1MaxPaise: e.TIER1_MAX_RUPEES * 100,
  tier2MaxPaise: e.TIER2_MAX_RUPEES * 100, coolingSeconds: e.DEMO_MODE === 'true' ? 10 : e.COOLING_SECONDS,
  policyEscalation: e.POLICY_ESCALATION === 'true',
  stepTimeoutSeconds: e.STEP_TIMEOUT_SECONDS, lockoutFails: e.LOCKOUT_FAILS, lockoutMinutes: e.LOCKOUT_MINUTES,
});
