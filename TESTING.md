# Testing Evolve

Run `npm test` from the project folder. In PowerShell on Windows, use `npm.cmd test`.

## Rehearse with text

1. Sign in at http://localhost:3000/guardian/ with PIN `1234`. Reset the demo if necessary and confirm the starting balance is ₹3,000.
2. Open http://localhost:3000/user/?demo=1. Type `Nikhil ki 100 rupees kottu` and send it. Choose `Reddy` when both Nikhils are offered.
3. Enter the two words shown in the read-back, followed by `yes`. Check the receipt and the guardian balance of ₹2,900.
4. Type `not me`. The wallet freezes and the guardian sees an alert. Unfreeze it on the guardian page to rehearse again.

## Rehearse with sound

1. Configure Sarvam as described in the README. Open the owner page on localhost or HTTPS. Keep the guardian page open in a second tab.
2. Tap once, allow access to the microphone, and say “Nikhil ki 100 rupees kottu”. Pause to end the turn.
3. After the choice prompt, say “Reddy”. After the read-back, say both challenge words, then “yes” or the confirmation word in the read-back. Listen for the receipt and verify the updated balance on the guardian page.
4. After the receipt, say “not me”. Check that the guardian page displays the freeze alert.

The automated audio tests use synthetic WAV files and stub Sarvam HTTP responses. To check recognition accuracy and speech on a phone, run the spoken rehearsal with your own key and microphone.
