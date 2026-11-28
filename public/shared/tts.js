import { locale } from './ui.js';

export function speakText(text, lang) {
  if (!window.speechSynthesis || !text) return Promise.resolve();
  return new Promise(resolve => {
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = locale[lang] ?? locale.en;
    speech.onend = speech.onerror = () => resolve();
    window.speechSynthesis.speak(speech);
  });
}
