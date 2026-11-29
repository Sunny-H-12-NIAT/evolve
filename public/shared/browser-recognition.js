import { locale } from './ui.js';

export const BrowserRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

export function recognizeInBrowser(lang, signal, onSpeechStart) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const recognition = new BrowserRecognition();
    let transcript = '';
    let settled = false;
    let heardSpeech = false;
    recognition.lang = locale[lang] || locale.en;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    function finish(error) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', stop);
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve(signal.aborted ? null : transcript.trim() || null);
    }

    function stopCapture(error) {
      finish(error);
      try { recognition.abort(); } catch { /* The browser may have already closed the audio input. */ }
    }

    const stop = () => stopCapture();
    function reportSpeechStart() {
      if (heardSpeech || settled) return;
      heardSpeech = true;
      onSpeechStart?.();
    }

    const deadline = setTimeout(stop, 10_000);
    signal.addEventListener('abort', stop, { once: true });
    recognition.onspeechstart = reportSpeechStart;
    recognition.onresult = event => {
      for (let index = event.resultIndex; index < event.results.length; index++) {
        if (!event.results[index].isFinal) continue;
        reportSpeechStart();
        transcript += ' ' + event.results[index][0].transcript;
      }
    };
    recognition.onend = () => finish();
    recognition.onerror = event => {
      if (['no-speech', 'aborted'].includes(event.error)) finish();
      else stopCapture(new Error(event.error));
    };
    try { recognition.start(); } catch (error) { finish(error); }
  });
}
