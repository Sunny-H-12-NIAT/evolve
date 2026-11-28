# Evolve

**Money that listens.** Evolve is a voice-first closed mock wallet for the India Runs on Voice hackathon. It uses simulated funds.

## Run locally

Use Node.js 20 and npm. From the project folder, run these commands in PowerShell.

```powershell
Copy-Item .env.example .env
npm.cmd ci
npm.cmd start
```

Open http://localhost:3000/guardian/ and sign in with the demo PIN `1234`.
Open http://localhost:3000/user/?demo=1 to rehearse without a microphone.
The demo starts in English. A guardian can choose Hindi or Telugu under Spending limits. The voice session can also use the language it detects in an utterance.
The health check is at http://localhost:3000/api/health. Run `npm.cmd test` to check the project. On macOS or Linux, use `npm` without the `.cmd` suffix.

Real UPI deployment would need a licensed wallet or bank partner.

## Use the microphone

Set `SARVAM_API_KEY` in `.env` and set `STT_PROVIDER=sarvam`. Set `TTS_PROVIDER=sarvam` for Sarvam speech, or keep `browser` for your device’s installed voices. Restart the server and open http://localhost:3000/user/. Tap the large button once and allow microphone access. The page listens again after a reply that calls for another turn.

Evolve sends recorded turns to Sarvam for transcription in this mode. Sarvam synthesis also receives the text of replies when enabled. If synthesis is unavailable, the page uses the browser’s text-to-speech. The spoken text is also visible and announced in a live region.

Evolve takes its turn cues from [RealtimeVoiceChat](https://github.com/KoljaB/RealtimeVoiceChat/tree/e320eef5508921408266a0af9a818f3902a0d86c), which captures short audio frames and tracks when playback starts and stops. Evolve detects pauses locally, uploads one WAV per finished turn, and pauses capture during read-backs and challenges. A completed challenge is still required before the wallet can debit.

## Demo on a phone

Phone browsers need HTTPS for microphone access. Change the guardian PIN and session signing secret in `.env` before sharing a link. With the Node server running and [ngrok](https://ngrok.com/download) installed and signed in, run:

```powershell
ngrok http 3000
```

On the phone, open the HTTPS URL returned by ngrok and append `/user/`. Use `/guardian/` on the same host for guardian controls. Stop the tunnel when the demo ends.

## Current checkpoint

M3 supports tier 1 payments. Speaker enrollment, actual speaker matching, and lockout are scheduled for M4. The mock biometric step, guardian approval, and cooling are scheduled for M5. The wallet refuses to execute payments that require those steps at this checkpoint.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port, 3000 by default. |
| `DEMO_MODE` | Seed the mock wallet and enable rehearsal controls. The cooling default is 10 seconds in demo mode. |
| `GUARDIAN_PIN`, `SESSION_SECRET` | Guardian login and cookie signing. The example secret generates a fresh key per server start. Use a private value of at least eight characters for persistent sign-ins. |
| `STT_PROVIDER`, `TTS_PROVIDER` | Select `mock` or `sarvam` for recognition and `browser` or `sarvam` for speech synthesis. |
| `SARVAM_API_KEY`, `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER` | Server-side credential and model settings. |
| `LLM_PROVIDER` | Use `rules` for the built-in intent parser. |
| `SPEAKER_URL`, `SPEAKER_VERIFY_MODE`, `SPEAKER_THRESHOLD` | Reserved for speaker verification. The configured modes are `off`, `mock`, and `on`. |
| `TIER1_MAX_RUPEES`, `TIER2_MAX_RUPEES` | Initial thresholds for a new wallet. The demo seed uses fixed thresholds. |
| `COOLING_SECONDS`, `STEP_TIMEOUT_SECONDS` | Guardian cooling window and voice step timeout. |
| `LOCKOUT_FAILS`, `LOCKOUT_MINUTES` | Reserved for the speaker failure count and lockout duration. |
