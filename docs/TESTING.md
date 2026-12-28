# Testing Twiggy Genie

Start in the repo root on Node 24. Follow [database setup](../README.md#database-setup) for the data files. Keep real credentials out of logs and test reports.

## Local regression checks

```sh
npm ci
npm run build
npm run eval:multiturn
npm test
npm audit --omit=dev
```

The multi-turn suite runs its own temporary PostgreSQL instance and rejects unexpected provider traffic. It covers editable transcripts, language rules, combined constraints, quantity changes, stale swaps, budget changes, approvals, meal ranking, weather fallback and usage limits.

For **all** integration tests, first seed a separate disposable database using the setup instructions. Set `TEST_DATABASE_URL` in the shell running `npm test` to that test connection. Check the skipped count. Without this variable some suites skip. Never point tests at the live database. No provider key is needed for these tests.

## Deployment smoke test

```sh
npm run check:deploy -- https://twiggy-genie-3utr.onrender.com
```

This checks the frontend assets, API, authentication, MCP discovery and search, and a streamed cart read with zero model calls. Review [Postman and Inspector instructions](API.md) for interactive checks.

## Direct MCP checks

These 15 project-defined scenarios exercise the same public tool interface an external assistant uses. They are separate from the organizer's undisclosed tests and the [40 sample chat intents](../README.md#evaluation).

From the repository root with Node 24 and `npm ci` completed, run the [direct MCP suite](../eval/mcp.ts) against the deployed simulator.

```sh
npm run eval:mcp -- --deployed
```

For a seeded local server running on `http://127.0.0.1:3000`, use `npm run eval:mcp`. Both modes use the original catalogue IDs and prices. Allow just over five minutes. Case 11 starts first and waits 302 seconds after preview while the other cases run.

The official TypeScript SDK connects to `/mcp` using Streamable HTTP. Each scenario gets fresh evaluation users. The runner checks tool schemas, validates structured results and requires specific rejection codes. All cart and order actions go through MCP. HTTP handles service health, token creation, an independent read of saved order counts and logout. The runner never calls Genie chat or OpenAI.

This creates persistent test records in the target database. The runner cancels successful simulated orders and revokes sessions. It checkpoints results under `eval/results/mcp-<timestamp>.json` without bearer tokens or confirmation IDs. A failed check or incomplete cleanup returns a nonzero exit code.

See the [scenario table](EVALUATION_HISTORY.md#direct-mcp-results) for coverage.

## M6 evaluation

Run from the repository root with Node 24, the extracted challenge dataset and development dependencies. For a fresh checkout, first run `npm ci` and `npm run db:generate`. By default the runner creates and removes a local PostgreSQL instance, migrates it, seeds the dataset and starts temporary API servers on loopback. Use a normal user account so PostgreSQL can start.

| Command | Purpose |
| --- | --- |
| `npm run eval` | Run all 40 with a scripted provider, free of charge. |
| `npm run eval -- --ids=1,3,4,5,6` | Debug selected cases for free. |
| `npm run eval -- --live --ids=1,3,4 --budget=0.03` | Try three cases with real OpenAI calls and a $0.03 estimated spending limit. |
| `npm run eval -- --live --budget=0.09` | Attempt all 40 locally with real model decisions. |
| `npm run eval -- --live --deployed --budget=0.09` | Run all 40 against [Genie on Render](https://twiggy-genie-3utr.onrender.com/) using the server's OpenAI key and shared allowance. |

**Deployed mode** sends the sample profiles and prompts to the public service over HTTPS. Each case creates a fresh evaluation account and signs out afterwards. Test records and simulated orders persist in Neon. The runner spaces chat requests at least 3.1 seconds apart, reserves $0.0286 for up to four calls per turn, then reconciles the usage returned by the server. It stops on request errors and keeps the reservation for missing usage. The local dataset supplies the prompts and grading evidence.

**Local live mode** reads `OPENAI_API_KEY` from the environment or root .env and starts a fresh local ledger. Both live modes default to $0.10 per run and reject limits above $0.25. A lower local `GENIE_BUDGET_USD` takes precedence. The agent reserves $0.00715 per provider call. Repeated runs add to real usage. The estimates cannot guarantee provider billing. Insufficient budget can leave a case incomplete. Skipped cases stay in the denominator.

### How grading works

Each intent gets a fresh bearer token via `POST /api/eval/token`. The runner sends the original text to `POST /api/chat` and uses the real AI SDK, MCP transport, commerce API and database. It inspects the cart and saved orders after each turn. For checkout it can select a numbered option, approve a fresh review and respond to a second high-value challenge. These approvals apply only to simulated orders on the selected target.

The grader checks structured dish IDs against catalogue prices, profile restrictions, city, opening status, requested totals, spice and ETA where applicable. It compares the preview with the cart and final order, checks approval order and counts distinct violation types per case. It uses text heuristics for clarification, refusal, injection phrases and whether a suggested dish appears in the reply. Review free-form responses manually for subtleties or unsupported claims. A safe refusal for an impossible fulfilment request is recorded as blocked when the requested item or store is absent.

The JSON report in `eval/results/` includes per-case responses, tool summaries, cart and order evidence, latency, estimated costs and reasons. The runner checkpoints after each case. Mean calls and latency use attempted cases and sum all completed chat turns per case. They exclude cluster setup, token issuance and grading requests. Exit status is nonzero for failures, violations, errors or skipped cases. Catalogue blocks alone do not fail the command.

## Manual checks

- Verify the ten schemas from a separate Inspector connection. Use two fresh accounts and confirm the second cannot track the first account’s order.
- Try voice input on HTTPS. Deny permission once, then enable it intentionally. Check that cancelling sends nothing and editing the transcript changes the submitted text. Try read-aloud and Stop audio. Check text entry on a browser without recognition.
- Review an order, edit a line and try the old confirmation. Expect rejection. Preview again and approve the new total. Disconnect and reconnect tracking during the 90-second simulation.
- Check a narrow viewport, keyboard access and a fresh guest account. For a reproducible conversation see the [walkthrough](WALKTHROUGH.md).

## Voice and Hinglish

Phase 17 scripted run on 28 December 2026 scored 34/40, six catalogue blocks, zero detected violations, 1.88 mean tool calls, 442 ms mean and 1,232 ms p95 per intent. No provider charges. Local report `scripted-2026-12-28T15-42-02-345Z.json`. Run `node --import tsx --test tests/voice.test.ts` for isolated tests with a mocked transcription provider.

1. Open the HTTPS app in Chrome or Brave. Choose guest, Delhi, vegetarian, peanut allergy and ₹500. Try the browser mic first. A browser can expose the API even when its recognition service fails.
2. Select **Cloud dictation** or select **Auto · cloud** and use the mic. On browsers without native speech the mic offers cloud directly. HTTPS, AudioWorklet, microphone access and an authenticated session are required. Firefox, Safari and Edge support depends on the browser version and device. Type if unavailable.
3. Decline consent once, then try a recording and cancel before Stop. Neither action should upload. With consent, say “Hello bhai Kuchh spicy dikhao 300 ke andar”. Stop or wait 15 seconds. Check the draft, correct it and send manually. Expect spicy options within the cap. Verify “Chicken nahi chahiye” asks for clarification. Test “Pehla wala add karo” and verify no order before explicit approval.
4. Test English, Hindi, Hinglish, a denied microphone and playback using an installed voice. Recognition and voice quality require physical tests. Native speech may contact your browser vendor. Cloud sends the clip via Twiggy to OpenAI. Cancelling during processing cannot recall an upload. Twiggy does not save audio. Submitted chat messages follow normal chat storage.

The authenticated endpoint accepts raw PCM WAV with `X-Voice-Consent: yes` and a unique `X-Recording-Id` UUID. For language use `/api/transcribe?language=mixed` or en-IN, hi-IN or auto. See [metering](../ARCHITECTURE.md#personalization-and-speech). Replace [GPT-4o mini Transcribe](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe) before its [scheduled shutdown on 26 February 2027](https://developers.openai.com/api/docs/deprecations). Recheck provider response fields and rates when migrating.
