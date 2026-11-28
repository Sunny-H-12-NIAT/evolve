import { z } from 'zod';
import { locale } from '../../core/i18n.js';
import { speakBrowser } from './browser.js';

const rendered = z.object({ audios: z.array(z.string().regex(/^[a-z0-9+/]+={0,2}$/i)).min(1) });

export async function speakSarvam({ text, lang }, settings, fetchSpeech) {
  if (!settings.sarvamApiKey) return speakBrowser();
  try {
    const response = await fetchSpeech('https://api.sarvam.ai/text-to-speech', {
      method: 'POST', headers: { 'api-subscription-key': settings.sarvamApiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text, language_code: locale[lang], model: settings.sarvamTtsModel,
        speaker: settings.sarvamTtsSpeaker, output_audio_codec: 'wav',
      }),
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return speakBrowser();
    const result = rendered.safeParse(await response.json());
    if (!result.success) return speakBrowser();
    return { audioBase64: result.data.audios[0] };
  } catch {
    return speakBrowser();
  }
}
