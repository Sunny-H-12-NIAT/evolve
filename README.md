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

## Payment checks

All payments require a spoken read-back and a two-word confirmation. Higher amounts can require the mock biometric button. New or untrusted payees and tier 3 amounts also require guardian approval and a cooling period. The guardian can deny or freeze a payment before the wallet debits. The owner can say “cancel” during cooling or “not me” to freeze the wallet.

## Enroll and verify a voice

From the project folder, use Python 3.11 to install the CPU speaker service, download the pinned SpeechBrain model, and start the service on loopback:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r speaker/requirements.txt
.\.venv\Scripts\python.exe -m speaker.download_model
.\.venv\Scripts\python.exe -m uvicorn speaker.app:app --host 127.0.0.1 --port 8001
```

In the Node terminal, set `STT_PROVIDER=sarvam` and `SPEAKER_VERIFY_MODE=on` in `.env`, supply the Sarvam key, and restart Node. Sign in as the guardian, then open http://localhost:3000/enroll/. Complete the prompts before trying a payment on the owner page. Pending recordings are represented by embeddings in memory. The completed voiceprint stays in `speaker/voiceprints/`. Keep the Python service on loopback.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port, 3000 by default. |
| `DEMO_MODE` | Seed the mock wallet and enable rehearsal controls. Cooling takes 10 seconds in demo mode, or 3 seconds for new payments when the owner enables the option in text rehearsal. |
| `GUARDIAN_PIN`, `SESSION_SECRET` | Guardian login and cookie signing. The example secret generates a fresh key per server start. Use a private value of at least eight characters for persistent sign-ins. |
| `STT_PROVIDER`, `TTS_PROVIDER` | Select `mock` or `sarvam` for recognition and `browser` or `sarvam` for speech synthesis. |
| `SARVAM_API_KEY`, `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER` | Server-side credential and model settings. |
| `LLM_PROVIDER` | Use `rules` for the built-in intent parser. |
| `SPEAKER_URL`, `SPEAKER_VERIFY_MODE`, `SPEAKER_THRESHOLD` | Local speaker service, verification mode (`off`, always-accept `mock`, or `on`), and cosine similarity threshold. |
| `TIER1_MAX_RUPEES`, `TIER2_MAX_RUPEES` | Initial thresholds for a new wallet. The demo seed uses fixed thresholds. |
| `COOLING_SECONDS`, `STEP_TIMEOUT_SECONDS` | Guardian cooling window and voice step timeout. |
| `LOCKOUT_FAILS`, `LOCKOUT_MINUTES` | Number of consecutive failures within ten minutes and duration of the wallet-wide lockout. |
