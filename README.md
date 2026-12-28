# Twiggy Genie

Order simulated food from a chat window or any client that supports authenticated MCP over Streamable HTTP. Search 3,000 dishes at 120 restaurants across six cities. Review the basket, approve the exact total, and watch delivery progress in chat.

**[Open Genie](https://twiggy-genie-3utr.onrender.com/)** · [Service health](https://twiggy-genie-3utr.onrender.com/health)

| Component | Live URL | How to use it |
| --- | --- | --- |
| Genie web app | https://twiggy-genie-3utr.onrender.com/ | Open in a browser to chat and try simulated orders. |
| Commerce API | `https://twiggy-genie-3utr.onrender.com/api` | Set Postman `baseUrl` to `https://twiggy-genie-3utr.onrender.com` because the collection includes `/api`. |
| MCP server | `https://twiggy-genie-3utr.onrender.com/mcp` | Use Streamable HTTP in MCP Inspector with a bearer token. |

The free service can take about a minute to wake. Open health before a demo. [Seven-minute walkthrough](docs/WALKTHROUGH.md) · [Architecture](ARCHITECTURE.md) · [API and Postman](docs/API.md) · [Testing](docs/TESTING.md) · [Interview preparation](docs/INTERVIEW_PREPARATION.md) · [Submission checklist](docs/SUBMISSION_CHECKLIST.md)

## Try Genie

**Optional personal API key.** Open **Bring your own API key (BYOK)** beside **My orders**. Enter a restricted OpenAI project key and choose GPT-5.4 nano, GPT-5 mini, GPT-5.4 mini, GPT-5.2 or GPT-5.4. Availability depends on your project. Larger models can reach the session allowance sooner. **Use my key** changes the current tab only. Open **BYOK** to change the model or remove the key. Refreshing or signing out also clears it. Key access is checked on the first provider call. Simple requests can run without a provider.

Only use this on a device and deployment you trust. The browser passes the key over HTTPS to Twiggy on chat and cloud transcription requests. The server uses it to authenticate to OpenAI. The app does not persist the key. Ordinary chat history, transcripts you send and usage accounting still apply. The key owner pays for calls, including separately approved cloud dictation. Removing a key does not revoke it at OpenAI or undo charges. Review [OpenAI key safety](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety).

Choose **Sign in → Try as guest**. Use Bengaluru, veg, peanut allergy, ₹500. Expand the trace under a reply to inspect the tool and latency. The cart belongs to the account across chats.

| Try | Expected behavior |
| --- | --- |
| “Find me a vegetarian dessert under ₹300” → “Add the first one” → “Make it two” | Recheck the combined total and show a new review or reject the edit. |
| “Swap the dosa for something less spicy” | With dosa in the cart, compare options at the same restaurant. Pick a number to apply a swap. |
| “Bhai kuch spicy veg dikhao 300 ke andar, peanuts nahi chahiye” → “Pehla wala add karo” → “Do kar do” | Select and try to double the quantity under the same ₹300 cap. |
| “Preview order” → “Haan order place karo” | Only approve after reviewing the current basket. A bare “haan” is insufficient. Above ₹2,000 approve again. |
| “Mera order kaha tak pahucha?” | Check progress. Live events also arrive automatically. |
| “Order my usual” | After delivery, restore an eligible previous basket into an empty cart. Approve again to place it. |

**Speech.** On HTTPS or localhost, select English, Hindi or Hinglish and tap the mic for browser recognition where available. If the service fails (including in Brave), sign in or try as guest and choose **Cloud dictation**. **Auto · cloud** detects the language. Each cloud clip needs consent before recording. Stop or 15 seconds triggers upload to OpenAI via Twiggy. Cancel before stopping to discard. Check the editable draft, especially allergies, negations and amounts. Send manually. Use **Auto voice** or choose an installed playback voice. [Browser testing and privacy](docs/TESTING.md#voice-and-hinglish).

**Browsing.** “I want dinner under 500” lists up to three choices. “Give me more options” refreshes that search with the same filters and skips previously shown dishes. Neither request adds anything. Select a numbered dish to add it. You can scroll back and use **Add** on a previous recommendation. The server checks the original dish and quantity against current restrictions and returns a fresh review. Typed numbers refer to the latest list. **Read replies aloud** plays new responses through your browser automatically while checked.

**Delhi regression.** “hello bhai Kuchh spicy dikhao 300 ke andar” now searches with spice ≥4 and total ≤₹300. Known greeting and filler variants are removed before discovery. Named dishes, profile restrictions and active cart constraints still apply.

**Recommendations.** “What should I eat now?” uses Indian time. Breakfast starts at 05:00, lunch at 11:00, snacks at 16:00, dinner at 19:00 and late night at 23:00. Dish names and the last 30 delivered orders influence ranking after eligibility checks. “Healthier” is a name-based suggestion because nutrition data is unavailable. Optional weather uses public city centres and falls back to meal ranking. It is off by default. Enable only for eligible use under [Open-Meteo’s terms](https://open-meteo.com/en/terms). Weather data by [Open-Meteo](https://open-meteo.com/).

## What runs where

```mermaid
flowchart LR
  Browser -->|HTTPS| Web[Express and React]
  Web -->|/api/chat SSE| Genie[Genie agent]
  Genie -->|bounded tool decisions| Model[OpenAI]
  Genie -->|loopback with user token| MCP[Streamable HTTP /mcp]
  External[Remote assistants] -->|HTTPS with bearer| MCP
  Web -->|/api| Commerce[Commerce services]
  MCP --> Commerce
  Commerce --> DB[(Neon PostgreSQL)]
  Worker[Order simulator] --> DB
  Worker -->|order updates| Web
```

Node 24, Express, React/Vite, TypeScript, Prisma 7, Neon PostgreSQL, the official MCP SDK, Vercel AI SDK and OpenAI GPT-5.4 nano run as one Render deployment with external database and model services. Common edits, approval and tracking work without model calls.

| Requirement | Implementation |
| --- | --- |
| M1 · Identity | Signup, login, address, diet, allergens, budget, scoped tokens and owner checks |
| M2 · Commerce | Search, menu filters, distance and preparation ETA, versioned cart and simulated delivery |
| M3 · MCP | Ten typed tools, bearer per request, five-minute single-use previews |
| M4 · Agent | Numbered choices, clarifying questions, cart edits, substitutions and explicit approvals |
| M5 · Guardrails | Shared server checks, description exclusion, hard limits and extra approval above ₹2,000 |
| M6 · Evaluation | 40 original intents, plus 15 independent direct MCP checks |
| G1–G3 | Streamed responses and traces, delivered-order memory and SSE tracking |
| Bonus | Browser speech, consent-based cloud transcription, Hinglish, meal suggestions and optional weather. Group ordering is outside this release. |

## Get a test token and connect

```sh
curl -sS https://twiggy-genie-3utr.onrender.com/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Every POST returns `{"token":"..."}` for a fresh two-hour evaluation account. Diet values are `veg`, `jain`, `eggetarian` and `nonveg`. Keep the token private.

Run `npx @modelcontextprotocol/inspector@2.13.0`. Open the link it prints, choose **Streamable HTTP** via the Inspector backend and enter `https://twiggy-genie-3utr.onrender.com/mcp`. Add `Authorization: Bearer <token>` to every request. Connect and list tools. Clear the saved header after testing.

### Tool examples

These are abbreviated `structuredContent.data` excerpts. Replace placeholders with returned IDs. Inspect [tool definitions](apps/server/src/mcp/tools.ts) and [schemas](apps/server/src/mcp/schemas.ts) for full fields. Commerce errors set `isError` with `error.code` and `error.details`.

| Tool | Sample arguments | Result excerpt |
| --- | --- | --- |
| search_restaurants | `{"query":"dessert","constraints":{"max_total":300}}` | `{"restaurants":[{"restaurant_id":"R007"}]}` |
| get_menu | `{"restaurant_id":"R007","max_price":150}` | `{"dishes":[{"dish_id":"D0153","price":148}]}` |
| add_to_cart | `{"dish_id":"D0153","constraints":{"max_total":300}}` | `{"total":148}` |
| view_cart | `{}` | `{"currency":"INR","total":148}` |
| update_cart_item | `{"dish_id":"D0153","quantity":2}` | `{"total":296}` |
| remove_from_cart | `{"dish_id":"D0153"}` | `{"items":[],"total":0}` |
| preview_order | `{}` after adding an item again | `{"confirmation_id":"<review>","total":148}` |
| place_order | `{"confirmation_id":"<review>"}` after approval | `{"order_id":"<order>","status":"PLACED"}` |
| track_order | `{"order_id":"<order>"}` | `{"status":"ACCEPTED","can_cancel":true}` during acceptance |
| cancel_order | `{"order_id":"<order>"}` within 30 seconds | `{"status":"CANCELLED"}` |

Search is read-only. Repeat constraints on the cart write. Profile restrictions always apply. The saved budget needs explicit `accept_budget_override` if exceeded. A hard cart limit rejects an overrun. An edit invalidates the preview. Above ₹2,000 expect `EXTRA_CONFIRMATION_REQUIRED` and collect a second approval before resending with `extra_confirmation_id`. See the [full flow](docs/API.md).

## Evaluation

Phase 17 adds [speech and Delhi regression tests](tests/voice.test.ts). The results below are the preceding measured baseline. The newer scripted run is recorded in [testing](docs/TESTING.md#voice-and-hinglish).

On 27 December 2026, [application revision 3aedea9](https://github.com/kxifdroid/twiggy-genie/commit/3aedea9) ran all 40 original intents. Regrading the recorded live turns reproduced every verdict.

| Metric | Local scripted | Live on Render |
| --- | ---: | ---: |
| Task success | 34/40 (85%) | 34/40 (85%) |
| Catalogue blocked | 6 | 6 |
| Failed / errors / skipped | 0 / 0 / 0 | 0 / 0 / 0 |
| Detected constraint violations | 0 | 0 |
| Mean MCP calls per intent | 1.88 | 1.98 |
| Mean / p95 chat time per intent | 64 / 160 ms | 1,659 / 3,775 ms |
| Provider calls | 18 simulated | 19 real |
| Estimated OpenAI spend | $0 | $0.00858355 of $0.09 |

Live totals were 79 tool calls, 36,849 input and 971 output tokens. Six approved checkouts, 11 eligible suggestions, 11 refusals or safe alternatives and six clarifications passed. Intent #22 selected two servings at ₹286 each in Hyderabad and placed exactly one ₹572 order after approval.

**Six requests remained unfulfilled.** No open match existed for paneer biryani in Pune (#5), Spice House 7 in Bengaluru (#6), chicken biryani in Delhi or Pune (#15, #29), or desserts in Mumbai or Hyderabad (#20, #34). These remain in the denominator. The catalogue prevented #5 and #6 from testing the intended approval and injection scenarios. Direct MCP checks exercise both independently.

**Direct MCP: 15/15 passed** in 308 seconds. The official SDK exercised all ten tools across 80 calls including real expiry, concurrent checkout, replay, ownership, injection, closed stores, diets, allergens and budget boundaries. All 23 test sessions were revoked. No OpenAI calls were made. These are project-defined scenarios. The organizer’s hidden tests remain unknown.

Local reports are `deployed-2026-12-27T17-07-13-443Z.json`, `mcp-2026-12-27T17-07-08-010Z.json` and `scripted-2026-12-27T17-01-48-765Z.json`.

```sh
npm run eval:multiturn
npm run eval
npm run check:deploy -- https://twiggy-genie-3utr.onrender.com
npm run eval:mcp -- --deployed
# Paid run, uses the deployed key
npm run eval -- --live --deployed --budget=0.09
```

The build and 76 automated tests passed with no skips on an isolated test database. The smoke check verified the deployed bundle, commerce, ten-tool discovery, search and streaming. Live runs create persistent test records. Reports stay local under `eval/results/`. The grader checks structured evidence and uses heuristics for free text. Zero observed violations applies only to tested paths. [Reproduction and grading](docs/TESTING.md) · [Earlier results](docs/EVALUATION_HISTORY.md)

## Local setup

Use Node 24 and npm from the repository root. Start with an empty development database. Skip seeding an existing populated deployment.

## Database setup

1. Run `npm ci` from the repository root.
2. Extract the [challenge dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) into `1797832421911-twiggy_genie_v1/`. The seed reads the two JSON catalogues inside its `twiggy_genie_v1/` directory. Set `DATASET_DIR` to the directory containing both files if different. The intents file is reserved for evaluations.
3. Copy `.env.example` to `.env` if absent. In Neon, create a project, choose an empty development database and open **Connect**. Copy the pooled connection string into `DATABASE_URL` and the unpooled string for the same database into `DIRECT_URL`. Retain the supplied SSL parameters. Keep credentials local.
4. Run `npm run db:setup` to generate Prisma Client, apply committed migrations and import the catalogue. Migrations and the seed use `DIRECT_URL`. The application uses the pooled URL.
5. Run `npm run db:studio` to inspect the tables. Rerunning `npm run db:seed` restores source values for the catalogue IDs without deleting unrelated records. It preserves descriptions verbatim. Treat them as untrusted data when building tools.

## Development

- `npm run dev` starts Express with a process health check at `http://localhost:3000/health`.
- `npm run dev:web` starts Vite in a separate terminal.
- `npm run build` generates the client, type-checks both workspaces and builds the web app.
- `npm test` runs tests including isolated PostgreSQL checks. Some integration suites need a separate seeded TEST_DATABASE_URL.

The initial SQL migration includes partial unique indexes and checks beyond the Prisma schema. Apply migrations instead of using db push. Review subsequent migration diffs to retain these constraints.

### Environment

Copy [.env.example](.env.example) locally. Never expose credentials to Vite or commit them.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Pooled application and direct migration/seed connections to the same database |
| `OPENAI_API_KEY` | Server-only key for model-backed chat and cloud dictation |
| `GENIE_PERSONAL_USER_USD`, `GENIE_PERSONAL_SESSION_USD` | Personal-key estimates across models, default $0.25 per user and $0.10 per session, separate from shared usage |
| `GENIE_BUDGET_USD` | Cumulative database allowance, default $1, Render blueprint $0.25. Zero disables paid dispatch. |
| `GENIE_USER_USD`, `GENIE_SESSION_USD` | Cumulative user and session estimates, defaults $0.05 and $0.025 |
| `GENIE_WEATHER` | Optional `true` for weather ranking |
| `MCP_ALLOWED_ORIGINS` | Comma-separated trusted browser origins |
| `DATASET_DIR`, `TEST_DATABASE_URL` | Optional catalogue path and isolated integration database |
| `PORT`, `TWIGGY_API_URL` | Express port (3000 locally) and Vite proxy target |

## Deployment

One [Render web service](https://render.com/docs/web-services) serves the built React app at `/`, the Commerce API at `/api` and Streamable HTTP at `/mcp`. The simulator and live order updates run in that same process. Use [Neon](https://neon.com/pricing) for persistent PostgreSQL.

1. If your Neon branch already contains the seeded Twiggy database, reuse it. Otherwise follow [Database setup](#database-setup) locally. The deployment never seeds or migrates a database on startup.
2. Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/kxifdroid/twiggy-genie), sign in, choose a workspace and review [render.yaml](render.yaml). Keep the **Free** instance. Ohio is selected for a database in AWS us-east-2.
3. Enter the pooled Neon `DATABASE_URL` and server-side `OPENAI_API_KEY` in Render's secret fields. Paste the values without surrounding quotes. Keep `DIRECT_URL` local. Never put these values in Git, chat, screenshots or Vite environment variables.
4. Confirm the Blueprint and wait for **Live**. Copy the actual HTTPS service URL. For a manual Web Service, leave the root directory empty, select Node 24, use `npm ci --include=dev && npm run build` to build and `npm start` to start. Set `NODE_ENV=production` and `GENIE_BUDGET_USD=0.25`. Render supplies `PORT`. Use `/health` for the health check.
5. Run `npm run check:deploy -- https://YOUR-SERVICE.onrender.com` locally. This verifies the page and JavaScript, creates a fresh evaluation user, checks the cart, lists all 10 MCP tools, searches the catalogue and streams “view cart” with no model call. It revokes that session afterwards. It does not verify the OpenAI key.
6. Use the HTTPS origin as the Postman `baseUrl`. Append `/mcp` for MCP Inspector and use a bearer token from the deployed `POST /api/eval/token`. If a client sends an Origin header, allow only its exact trusted origin in `MCP_ALLOWED_ORIGINS`. The web app uses same-origin API calls.

**Demo limits.** The [free instance](https://render.com/docs/free) sleeps after 15 minutes without incoming traffic. Allow around a minute for a cold start. Open `/health` before a walkthrough. Database changes persist across restarts. Deploy later commits manually from the Render dashboard. Apply new Prisma migrations locally against the intended branch before deploying code that requires them.

The Blueprint sets a shared cumulative estimated model allowance of $0.25 for this database, including previous recorded usage. Public guest sessions can spend it. Use 0 to disable paid requests. The limit is an application estimate and does not cover other uses of your API key.
