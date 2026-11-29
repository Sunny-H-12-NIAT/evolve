export const maxTurnSeconds = 8;
const trailingSilenceSeconds = 1.2;
const minimumClipSeconds = .4;
const minimumVoiceSeconds = .06;
const preRollSeconds = .18;
const tailSeconds = .24;
const voiceThreshold = .014;

export function createTurnCapture(rate, onSpeechStart) {
  const limit = Math.floor(rate * maxTurnSeconds);
  const preRoll = Math.round(rate * preRollSeconds);
  const tail = Math.round(rate * tailSeconds);
  const chunks = [];
  let length = 0;
  let voicedFrom = null;
  let voiceStart = null;
  let voiceEnd = null;

  return {
    push(chunk) {
      const frame = chunk.subarray(0, limit - length);
      chunks.push(frame);
      const start = length;
      length += frame.length;

      let energy = 0;
      for (const sample of frame) energy += sample * sample;
      if (Math.sqrt(energy / frame.length) >= voiceThreshold) {
        voicedFrom ??= start;
        if (voiceStart !== null || length - voicedFrom >= rate * minimumVoiceSeconds) {
          if (voiceStart === null) {
            voiceStart = voicedFrom;
            onSpeechStart?.();
          }
          voiceEnd = length;
        }
      } else {
        voicedFrom = null;
      }

      return length === limit || (voiceEnd !== null && length - voiceEnd >= rate * trailingSilenceSeconds);
    },

    finish() {
      if (voiceStart === null) return null;
      const from = Math.max(0, voiceStart - preRoll);
      const to = Math.min(length, voiceEnd + tail);
      if (to - from < rate * minimumClipSeconds) return null;

      const clip = new Float32Array(to - from);
      let offset = 0;
      for (const frame of chunks) {
        const end = offset + frame.length;
        if (end > from && offset < to) {
          clip.set(frame.subarray(Math.max(0, from - offset), Math.min(frame.length, to - offset)),
            Math.max(0, offset - from));
        }
        if (end >= to) break;
        offset = end;
      }
      return clip;
    },
  };
}
