import { z } from 'zod';
import { languages } from '../../core/i18n.js';

const recognized = z.object({ transcript: z.string().trim().min(1).max(600), language_code: z.string().nullable() });

export async function transcribeSarvam({ wavBuffer, languageHint }, settings, fetchSpeech) {
  if (!settings.sarvamApiKey) return null;
  const body = new FormData();
  body.set('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'turn.wav');
  body.set('model', settings.sarvamSttModel);
  body.set('language_code', 'unknown');
  if (['saaras:v3', 'saaras:v4'].includes(settings.sarvamSttModel)) body.set('mode', 'codemix');

  try {
    const response = await fetchSpeech('https://api.sarvam.ai/speech-to-text', {
      method: 'POST', headers: { 'api-subscription-key': settings.sarvamApiKey },
      body, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const result = recognized.safeParse(await response.json());
    if (!result.success) return null;
    const code = result.data.language_code?.split('-')[0];
    return { text: result.data.transcript, lang: languages.includes(code) ? code : languageHint };
  } catch {
    return null;
  }
}
