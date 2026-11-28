import { locale } from './ui.js';

function speakText(text, lang) {
  if (!window.speechSynthesis || !text) return Promise.resolve();
  return new Promise(resolve => {
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = locale[lang] ?? locale.en;
    const voices = window.speechSynthesis.getVoices();
    speech.voice = voices.find(voice => voice.lang === speech.lang)
      ?? voices.find(voice => voice.lang.startsWith(lang + '-'))
      ?? null;
    const deadline = setTimeout(() => {
      window.speechSynthesis.cancel();
      resolve();
    }, 45_000);
    speech.onend = speech.onerror = () => {
      clearTimeout(deadline);
      resolve();
    };
    window.speechSynthesis.speak(speech);
  });
}

function playWav(base64) {
  return new Promise((resolve, reject) => {
    const player = new Audio('data:audio/wav;base64,' + base64);
    const deadline = setTimeout(() => finish(new Error('Audio playback timed out')), 45_000);
    function finish(error) {
      clearTimeout(deadline);
      player.onended = player.onerror = null;
      player.pause();
      if (error) reject(error);
      else resolve();
    }
    player.onended = () => finish();
    player.onerror = () => finish(new Error('Audio playback failed'));
    player.play().catch(finish);
  });
}

export async function speak({ text, audio, lang, playAudio = playWav }) {
  if (audio) {
    try {
      await playAudio(audio);
      return;
    } catch {
      // Browser synthesis also handles blocked autoplay or unsupported audio.
    }
  }
  await speakText(text, lang);
}
