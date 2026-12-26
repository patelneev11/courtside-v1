# Foundation environment and spend checks

Validate a local, staging, or production environment before launch:

```sh
infra/spend/validate-env.mjs --env staging --input /path/to/staging.env
infra/spend/weekly-spend-tracker.mjs --input infra/spend/sample-weekly-spend.json
```

Omit `--input` for the validator to read process variables, or omit `--env` to infer the target from `APP_ENV`. Env files accept one assignment per line, optional single/double quotes and comments; undeclared or duplicate keys are rejected. Output only identifies keys or line numbers, not values. First-party local/staging domains must identify the sandbox (local can also use loopback); production-looking labels are blocked in sandbox URL checks. Opaque provider resource IDs cannot prove isolation: verify their account and project ownership against the sandbox inventory. Use synthetic values/providers for Foundation.

Prepare the weekly USD ledger from approved AWS billing exports (account-aliased daily spend) and normalized Anthropic call usage with video/clip charges. Declare the dates covered, including zero-spend days: coverage must begin by the first day of the week-start month and cover the week through Sunday UTC. Month-to-date spend includes only records through Sunday; weeks that cross months report each month separately. Each record needs a date and budgeted account alias; AI rows also identify a model and its input/output token usage and any clips. Use effective per-model pricing, without counting costs already included in the AWS export or multiplying one clip across multiple model calls. The sample prices and usage are synthetic.

For each budgeted account, include at least one AI row in the reported week (one in each part of a week that crosses months). Record explicit zero input and output tokens for a confirmed no-usage account; a missing row is not treated as zero. Models with a positive `usdPerClip` require an explicit integer `clips` count on every row, including `clips: 0` when no clips were processed.

The report checks combined AWS and AI totals per account and globally, weekly and month-to-date. At 80% the status warns; at 100% it reports a breach. Use `--format json` for automation or `--format markdown` for an operator handoff. This is offline reporting, not a billing control or the AI Coach's admission-time budget gate.
