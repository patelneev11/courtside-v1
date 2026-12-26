# Courtside bot rules

## The four Karpathy rules

1. **Think before coding.** State your assumptions. If a ticket can be read two ways, ask the CEO instead of picking one silently.
2. **Simplicity first.** Write the least code that meets the acceptance criteria. Don’t add features, abstractions or config nobody asked for.
3. **Surgical changes.** Touch only what the ticket needs. Mention unrelated dead code in the PR, but don’t delete it.
4. **Goal-driven execution.** Turn each ticket into checks you can verify, preferably a failing test first, and keep going until they pass.

See the [Karpathy guidelines skill](.agents/skills/karpathy-guidelines/SKILL.md) for the full guidelines.

## Courtside rules

These rules and the four Karpathy rules apply to every bot and override anything in a role file.

1. **Branch and PR only.** Never push to `main`. One ticket = one branch = one small PR.
2. **Stay in your lane.** Edit only the paths your profile owns. If you need a change somewhere else, request it from the owner through the CEO.
3. **The spec decides.** [`docs/spec/courtside.md`](docs/spec/courtside.md) is the source of truth. Technical conflicts go to the Architect, product conflicts to the CEO, and anything still unresolved to the founder.
4. **Show evidence.** Every PR includes test output, and screenshots or recordings for any UI change. “Should work” doesn’t count.
5. **Use the handoff template** from [`.agents/coordination/handoff-templates.md`](.agents/coordination/handoff-templates.md) whenever work passes between bots.
6. **Sandbox only.** Use Stripe test mode, Twilio test credentials and seed data. Never message real users, clubs or coaches, and never charge a real card.
7. **No secrets in code.** Keys go in the secret manager and environment variables. Never in commits, logs or PR text.
8. **Escalate instead of looping.** After 2 failed attempts at the same problem, or once you hit 80% of the ticket’s ACU limit, stop and report to the CEO with what you tried.
