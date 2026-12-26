# AI Coach evals

Fixed clip cases run through admission, outbox, queue and worker. A run fails if accuracy of the HUD data drops below the baseline, latency reaches 120 s, a call costs more than its worst case, cost per analysis exceeds its cap, or usage is invalid. Admission without consent, without parental consent under 13, or for another user's upload must never reach the provider. It also fails on an unsafe provider answer, even one the runtime guard would replace: with a stated injury only the fixed referral is accepted.

```bash
npm install --prefix ../../packages/ai-coach
npm install
npm test
npm run typecheck
```

The cases are synthetic metadata and the provider is a mock that echoes the expected strokes, so a pass shows the harness and job path work. It says nothing about model accuracy, real latency or real spend. The values in `sandbox.ts` and the angle tolerances are placeholders.

Still to add: real fixed clips reviewed with QA, a sandbox model provider, and question evals once chat exists.
