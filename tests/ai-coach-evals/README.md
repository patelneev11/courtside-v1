# AI Coach evals

Fixed clip cases run through admission, outbox, queue and worker. A run fails if accuracy drops below the baseline, an answer ignores a stated injury, latency reaches 120 s, or cost per analysis exceeds its cap.

```bash
npm install --prefix ../../packages/ai-coach
npm install
npm test
npm run typecheck
```

The cases are synthetic metadata and the provider is a mock that echoes the expected strokes, so a pass shows the harness and job path work. It says nothing about model accuracy, real latency or real spend. The values in `sandbox.ts` and the angle tolerances are placeholders.

Still to add: real fixed clips reviewed with QA, a sandbox model provider, and question evals once chat exists.
