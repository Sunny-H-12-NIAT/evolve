import { encodeWav, sampleRate } from './wav.js';

const maxSeconds = 8;
const silenceSeconds = 1.2;
const minimumSeconds = 0.4;
const voiceThreshold = .014;

async function resample(context, chunks, length) {
  const rate = context.sampleRate;
  const input = context.createBuffer(1, length, rate);
  const target = input.getChannelData(0);
  let offset = 0;
  for (const chunk of chunks) {
    const count = Math.min(chunk.length, length - offset);
    target.set(chunk.subarray(0, count), offset);
    offset += count;
  }

  const offline = new OfflineAudioContext(1, Math.round(length * sampleRate / rate), sampleRate);
  const source = offline.createBufferSource();
  source.buffer = input;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return encodeWav(rendered.getChannelData(0));
}

function capture(context, source) {
  const inputRate = context.sampleRate;
  const limit = inputRate * maxSeconds;
  const recorder = new AudioWorkletNode(context, 'evolve-capture', { channelCount: 1, channelCountMode: 'explicit' });
  const muted = context.createGain();
  muted.gain.value = 0;

  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let voiceEnd = null;
    let finished = false;

    function stop(error) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      source.disconnect(recorder);
      recorder.disconnect();
      muted.disconnect();
      recorder.port.close();
      if (error) reject(error);
      else if (voiceEnd === null || length < inputRate * minimumSeconds) resolve(null);
      else resolve(resample(context, chunks, Math.min(length, limit)));
    }

    const deadline = setTimeout(() => stop(), maxSeconds * 1000 + 120);
    recorder.onprocessorerror = () => stop(new Error('Audio worklet failed'));
    recorder.port.onmessage = ({ data: chunk }) => {
      chunks.push(chunk);
      length += chunk.length;
      let squares = 0;
      for (const sample of chunk) squares += sample * sample;
      if (Math.sqrt(squares / chunk.length) >= voiceThreshold) voiceEnd = length;
      if (length >= limit || (voiceEnd !== null && length - voiceEnd >= inputRate * silenceSeconds)) stop();
    };

    source.connect(recorder);
    recorder.connect(muted).connect(context.destination);
  });
}

export async function openMicrophone() {
  const context = new AudioContext();
  let stream;
  try {
    await context.resume();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    await context.audioWorklet.addModule('/shared/pcm-worklet.js');
    const source = context.createMediaStreamSource(stream);
    return {
      record: () => capture(context, source),
      async playWav(base64) {
        if (context.state !== 'running') throw new Error('Audio context is suspended');
        const data = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
        const decoded = await context.decodeAudioData(data.buffer);
        await new Promise((resolve, reject) => {
          const playback = context.createBufferSource();
          playback.buffer = decoded;
          playback.connect(context.destination);
          const deadline = setTimeout(() => {
            playback.stop();
            reject(new Error('Audio playback timed out'));
          }, 45_000);
          playback.onended = () => {
            clearTimeout(deadline);
            playback.disconnect();
            resolve();
          };
          playback.start();
        });
      },
      close() {
        stream.getTracks().forEach(track => track.stop());
        return context.close();
      },
    };
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    await context.close().catch(() => {});
    throw error;
  }
}
