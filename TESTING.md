# Testing Evolve

Run `npm test` from the project folder. In PowerShell on Windows, use `npm.cmd test`.

## Automated full rehearsal

After installing the Python speaker service and downloading its model as described in the README, run `npm.cmd run test:rehearsal` on Windows or `npm run test:rehearsal` on macOS or Linux. If your Python virtual environment lives outside `.venv`, set `EVOLVE_REHEARSAL_PYTHON` to its Python executable.

The rehearsal uses the real speaker model, a temporary wallet, and the model publisher’s public audio fixtures. It checks enrollment, the challenge, rejection of a second speaker, guardian approval and cooling, and the emergency freeze alert. The first run fetches the two public fixtures. Sarvam recognition and synthesis use fixed responses, so this command does not test a physical microphone, live speech services, or the 90-second timing.

## Rehearse with text

1. Sign in at http://localhost:3000/guardian/ with PIN `1234`. Reset the demo if necessary and confirm the starting balance is ₹3,000.
2. Open http://localhost:3000/user/?demo=1. Type `Nikhil ki 100 rupees kottu` and send it. Choose `Reddy` when both Nikhils are offered.
3. Enter the two words shown in the read-back, followed by `yes`. Check the receipt and the guardian balance of ₹2,900.
4. Type `not me`. The wallet freezes and the guardian sees an alert. Unfreeze it on the guardian page to rehearse again.

For the approval flow, type `pay Suresh 300`, answer the read-back challenge, and press **MOCK BIOMETRIC (prototype)**. In the guardian dashboard, wait for the request under **Pending approvals**. Deny once to check that the balance stays put. Start a fresh request and approve it. During cooling, type `cancel` to stop it or wait for the receipt and updated balance. The rehearsal checkbox applies a 3-second cooldown to new demo payments.

## Rehearse with sound

For a quick voice rehearsal without a Sarvam key, use **Start listening** on the demo page in a browser with speech recognition. Verify that the orb changes shape when listening, processing, and speaking. The mic should stay armed through a quiet turn, pause during the reply, and show **Mic off** when you press Escape. Try the typed commands if browser speech is unavailable.

During a voice payment that requires the mock biometric button, verify that the indicator shows **Mic paused**. Finish the step and wait for the reply to end. The mic should resume. If you press Escape while the button is visible, completing the step should leave the mic off.

1. Configure Sarvam as described in the README. Open the owner page on localhost or HTTPS. Open the guardian page on a second device or in a separate window. Leaving the owner tab stops its microphone.
2. Tap once, allow access to the microphone, and say “Nikhil ki 100 rupees kottu”. Pause to end the turn.
3. After the choice prompt, say “Reddy”. After the read-back, say both challenge words, then “yes” or the confirmation word in the read-back. Listen for the receipt and verify the updated balance on the guardian page.
4. After the receipt, say “not me”. Check that the guardian page displays the freeze alert.

## 90-second presentation

Before recording the presentation, configure Sarvam and start the local Python speaker service. Open the guardian and owner pages side by side. Keep a second person ready to speak from the owner page.

| Time | What to show |
| --- | --- |
| 0–12 s | The guardian signs in, tops up the mock wallet, and shows Nikhil Reddy as trusted and Suresh as untrusted. |
| 12–26 s | Show voice enrollment as the guardian completes the last sample or saves the prepared samples. To show every prompt, start the enrollment before the presentation. |
| 26–49 s | The owner says “Nikhil ki 100 rupees kottu”, chooses Reddy, then confirms with both spoken challenge words. Show the receipt and updated balance. |
| 49–56 s | A second person repeats the payment command. Wait for the spoken voice rejection and show that the balance stays unchanged. |
| 56–82 s | The owner pays Suresh ₹300, answers the challenge, and presses the mock biometric button. The guardian approves. Let cooling finish and listen for the receipt. |
| 82–90 s | The owner says “not me”. Show the guardian freeze alert. |

The automated audio tests use synthetic WAV files and stub Sarvam HTTP responses. Run the spoken presentation with your own key and microphone to check recognition, playback, and timing on the day.
