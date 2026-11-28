import { z } from 'zod';

const score = z.object({ score: z.number().min(-1).max(1), accepted: z.boolean() });
const counts = z.object({ count: z.number().int().min(0).max(11) });
const health = counts.extend({ enrolled: z.boolean() });

export function createSpeakerClient(settings, fetchSpeaker) {
  async function request(path, method, buffer, schema) {
    try {
      const url = new URL(path, settings.speakerUrl).href;
      const response = await fetchSpeaker(url, {
        method, signal: AbortSignal.timeout(8000), redirect: 'error',
        ...(buffer && { headers: { 'Content-Type': 'audio/wav' }, body: buffer }),
      });
      if (!response.ok) return { status: response.status };
      const result = schema.safeParse(await response.json());
      return result.success ? { data: result.data } : { status: 503 };
    } catch {
      return { status: 503 };
    }
  }
  return {
    health: () => request('/health', 'GET', null, health),
    sample: wav => request('/enroll/sample', 'POST', wav, counts),
    finish: () => request('/enroll/finish', 'POST', null, counts),
    async verify(wav) {
      const { status, data } = await request('/verify?threshold=' + encodeURIComponent(settings.speakerThreshold), 'POST', wav, score);
      if (status === 409) return 'not_enrolled';
      if (status === 422) return 'rejected';
      if (!data) return 'unavailable';
      return data.accepted && data.score >= settings.speakerThreshold ? 'accepted' : 'rejected';
    },
  };
}
