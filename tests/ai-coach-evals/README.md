# AI Coach evals

Fixed clip cases run through admission, outbox, queue and worker. A run fails if accuracy of the HUD data drops below the baseline, latency reaches 120 s, a call costs more than its worst case, cost per analysis exceeds its cap, or usage is invalid. Admission without consent, without parental consent under 13, or for another user's upload must never reach the provider. The eval checks the provider answer itself, including that it returns only the referral code when the player states an injury.

```bash
npm install --prefix ../../packages/ai-coach
npm install
npm test
npm run typecheck
```

The cases are synthetic metadata and the provider is a mock that echoes the expected strokes, so a pass shows the harness and job path work. It says nothing about model accuracy, real latency or real spend. The values in `sandbox.ts` and the angle tolerances are placeholders.

`npm test -- latency.bench.test.ts` runs the simulated SLA benchmark from admission through the authorized result poll, including queue time and retry backoff. It checks successful completion below 120 s and expiry at exactly 120 s; it does not measure production latency.

Still to add: real fixed clips reviewed with QA, a sandbox model provider, and question evals once chat exists.
