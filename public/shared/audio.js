import { encodeWav, sampleRate } from './wav.js';
import { createTurnCapture, maxTurnSeconds } from './turn-capture.js';

async function resample(context, samples) {
  const rate = context.sampleRate;
  const input = context.createBuffer(1, samples.length, rate);
  input.getChannelData(0).set(samples);

  const offline = new OfflineAudioContext(1, Math.round(samples.length * sampleRate / rate), sampleRate);
  const source = offline.createBufferSource();
  source.buffer = input;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return encodeWav(rendered.getChannelData(0));
}

function capture(context, source, signal, onSpeechStart) {
  if (signal?.aborted) return Promise.resolve(null);
  const turn = createTurnCapture(context.sampleRate, onSpeechStart);
  const recorder = new AudioWorkletNode(context, 'evolve-capture', { channelCount: 1, channelCountMode: 'explicit' });
  const muted = context.createGain();
  muted.gain.value = 0;

  return new Promise((resolve, reject) => {
    let finished = false;

    const abort = () => stop(undefined, true);
    function stop(error, discard = false) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
      source.disconnect(recorder);
      recorder.disconnect();
      muted.disconnect();
      recorder.port.close();
      if (error) return reject(error);
      const samples = discard ? null : turn.finish();
      resolve(samples ? resample(context, samples) : null);
    }

    const deadline = setTimeout(() => stop(), maxTurnSeconds * 1000 + 120);
    signal?.addEventListener('abort', abort, { once: true });
    recorder.onprocessorerror = () => stop(new Error('Audio worklet failed'));
    recorder.port.onmessage = ({ data: chunk }) => {
      if (turn.push(chunk)) stop();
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
    const tracks = stream.getAudioTracks();
    for (const track of tracks) track.enabled = false;
    await context.audioWorklet.addModule('/shared/pcm-worklet.js');
    const source = context.createMediaStreamSource(stream);
    return {
      async record(signal, onSpeechStart) {
        for (const track of tracks) track.enabled = true;
        try {
          return await capture(context, source, signal, onSpeechStart);
        } finally {
          for (const track of tracks) track.enabled = false;
        }
      },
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
