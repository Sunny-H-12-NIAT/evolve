# Evolve

**Money that listens.** Evolve is a voice-first closed mock wallet for the India Runs on Voice hackathon. It uses simulated funds.

## Run locally

Use Node.js 20 and npm. From the project folder, run these commands in PowerShell.

```powershell
Copy-Item .env.example .env
npm ci
npm start
```

Open http://localhost:3000/guardian/ and sign in with the demo PIN `1234`.
Open http://localhost:3000/user/?demo=1 to rehearse without a microphone.
The health check is at http://localhost:3000/api/health. Run `npm test` to check the project.

Real UPI deployment would need a licensed wallet or bank partner.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port, 3000 by default. |
| `DEMO_MODE` | Seed the mock wallet and enable rehearsal controls. The cooling default is 10 seconds in demo mode. |
| `GUARDIAN_PIN`, `SESSION_SECRET` | Guardian login and cookie signing. Replace the example values before sharing access. |
| `STT_PROVIDER`, `TTS_PROVIDER` | Select `mock` or `sarvam` for recognition and `browser` or `sarvam` for speech synthesis. |
| `SARVAM_API_KEY`, `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER` | Server-side credential and model settings. |
| `LLM_PROVIDER` | Use `rules` for the built-in intent parser. |
| `SPEAKER_URL`, `SPEAKER_VERIFY_MODE`, `SPEAKER_THRESHOLD` | Reserved for speaker verification. The configured modes are `off`, `mock`, and `on`. |
| `TIER1_MAX_RUPEES`, `TIER2_MAX_RUPEES` | Initial thresholds for a new wallet. The demo seed uses fixed thresholds. |
| `COOLING_SECONDS`, `STEP_TIMEOUT_SECONDS` | Guardian cooling window and voice step timeout. |
| `LOCKOUT_FAILS`, `LOCKOUT_MINUTES` | Reserved for the speaker failure count and lockout duration. |
