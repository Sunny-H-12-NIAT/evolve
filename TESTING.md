# Testing Evolve

Run `npm test` from the project folder.

## Rehearse with text

1. Sign in at http://localhost:3000/guardian/ with PIN `1234`. Reset the demo if necessary and confirm the starting balance is ₹3,000.
2. Open http://localhost:3000/user/?demo=1. Type `Nikhil ki 100 rupees kottu` and send it. Choose `Reddy` when both Nikhils are offered.
3. Enter the two words shown in the read-back, followed by `yes`. Check the receipt and the guardian balance of ₹2,900.
4. Type `not me`. The wallet freezes and the guardian sees an alert. Unfreeze it on the guardian page to rehearse again.
