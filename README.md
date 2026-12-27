# Twiggy Genie

**[Open Genie](https://twiggy-genie-3utr.onrender.com/)** · [Service health](https://twiggy-genie-3utr.onrender.com/health)

| Component | Live URL | How to use it |
| --- | --- | --- |
| Genie web app | https://twiggy-genie-3utr.onrender.com/ | Open in a browser to chat and try simulated orders. |
| Commerce API | `https://twiggy-genie-3utr.onrender.com/api` | Set Postman `baseUrl` to `https://twiggy-genie-3utr.onrender.com` because the collection includes `/api`. |
| MCP server | `https://twiggy-genie-3utr.onrender.com/mcp` | Use Streamable HTTP in MCP Inspector with a bearer token. |

For an evaluation token, send a JSON POST to `https://twiggy-genie-3utr.onrender.com/api/eval/token` with `{"diet":"veg","allergens":[],"city":"Bengaluru","budget":500}`. Use the returned token for authenticated API and MCP requests. The free service may take about a minute to wake up.

Run `npm run check:deploy -- https://twiggy-genie-3utr.onrender.com` to repeat the live checks without calling OpenAI.

Node 24 and npm workspaces. Express provides authentication, profiles, catalogue search, carts, ordering, MCP and Genie chat backed by PostgreSQL. The React app streams replies and tracks simulated orders.

[Deploy to Render](https://render.com/deploy?repo=https://github.com/kxifdroid/twiggy-genie) · [Deployment guide](#deployment) · [Architecture](ARCHITECTURE.md) · [Direct MCP checks](#direct-mcp-checks) · [Genie evaluation](#deployed-evaluation)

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
- `npm test` validates the local catalogue without connecting to a database.

The initial SQL migration includes partial unique indexes and checks beyond the Prisma schema. Apply migrations instead of using db push. Review subsequent migration diffs to retain these constraints.

## Phase 2 API

Run `npm run dev` from the root. The server loads `DATABASE_URL` from the root .env. Import [the collection](postman/Twiggy.postman_collection.json) in Postman and run the requests in order against `http://localhost:3000`. Each full run creates one signup, two evaluation accounts and two simulated orders in the configured database. Keep collection variables containing generated passwords and tokens private.

Send JSON bodies with Content-Type application/json. Protected routes expect `Authorization: Bearer <token>`.

| Method and path | Access | Behaviour |
| --- | --- | --- |
| POST /api/auth/signup | Public | Supply name, email, password (12–128 characters), and a nested profile. Returns a 24-hour web token. |
| POST /api/auth/login | Public | Supply email and password to open a new web session. |
| POST /api/auth/logout | Any session | Revoke the current token only. |
| GET /api/profile | Any session | Read the current user's preferences and default address. |
| PUT /api/profile | Web | Replace preferences and invalidate pending confirmations. |
| POST /api/auth/tokens | Web | Issue a seven-day MCP bearer token. The secret is returned once. |
| GET /api/auth/tokens | Web | List active MCP token IDs and timestamps. |
| DELETE /api/auth/tokens/:id | Web | Revoke one of your MCP tokens. |
| POST /api/eval/token | Public | Create a new isolated test account and a two-hour bearer token. |

### Obtain a test token

POST the following JSON directly to `/api/eval/token`. The response has exactly one field, `token`. Use it with GET /api/profile to verify the assigned identity. Send `Authorization: Bearer <token>` on each request to `/mcp`.

```json
{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

The same object goes inside `profile` on signup or directly in PUT /api/profile. Diet, allergens and city are required. Omitting budget clears the default spending preference on replacement. Diet accepts veg, jain, eggetarian or nonveg. Use the six dataset cities and the catalogue's allergen identifiers. Unknown allergens are rejected.

Signup and PUT also accept an address inside the profile, for example `{"label":"Home","address_text":"Indiranagar","lat":12.9784,"lng":77.6408}`. Without an address, new accounts and city changes use the reference coordinates in apps/server/src/profile.ts. Same-city updates retain the current address.

Session expiry blocks authentication but leaves the account in the database. Rate limits are per IP and per server process. Review proxy trust and shared rate limiting before scaling to multiple processes.

For integration tests, set `TEST_DATABASE_URL` in the shell to a separate, migrated and seeded test database and run `npm test`. These tests create records and skip when the variable is absent.

## Phase 3 commerce

Use the Postman **Run collection** action in numerical order with no delays. Requests 01–15 prepare auth and generate user IDs. Requests 16–48 use those tokens and capture versions, confirmation IDs, order IDs and the second approval automatically. A 4xx response is expected for rejection tests. Run request 42 within 30 seconds of request 38. Repeat request 48 to watch the final order advance.

All routes below use bearer authentication. Supply amounts as whole rupees and use the original catalogue IDs.

| Method and path | Input and result |
| --- | --- |
| GET /api/restaurants | Returns open restaurants in the delivery city with up to five eligible dish summaries each. |
| GET /api/restaurants/:id/menu | Returns matching eligible dishes for one open restaurant. |
| GET /api/cart | Current items, version, warnings, ETA and total. |
| POST /api/cart/items | Send dish_id, optional quantity (defaults to 1) and optional constraints. Adds to existing quantity. |
| PATCH /api/cart/items/:dish_id | Set absolute quantity, replacement_dish_id or both. A failed swap leaves the original item in place. |
| DELETE /api/cart/items/:dish_id | Remove a line. Removing the last line resets restaurant and temporary limits. |
| DELETE /api/cart | Explicitly clear all items and temporary limits before switching restaurants. |
| PUT /api/cart/budget | WEB only. Supply max_total and expected_cart_version to explicitly revise a hard cap. |
| POST /api/orders/preview | Send {} or expected_cart_version. Returns the total, default address and a five-minute confirmation_id. |
| POST /api/orders | Send confirmation_id after approval. Returns 201 with order_id. |
| GET /api/orders/:id | Owner-only timeline, remaining ETA and cancellation eligibility. |
| POST /api/orders/:id/cancel | Supply an optional reason during PLACED or ACCEPTED. |

Search and menu accept query, city, restaurant_name, cuisine, min_rating (restaurant), max_price (unit price), quantity, limit and the following flat filters. For example, `GET /api/restaurants?query=dosa&max_total=400&max_eta_minutes=45&exclude_allergens=peanut,soy`. Searches are read-only. Repeat the current request's restrictions in the cart mutation's constraints object to persist them.

```json
{"dish_id":"D0153","quantity":1,"constraints":{"diet":"veg","exclude_allergens":["tree_nut"],"max_total":150,"max_eta_minutes":60,"min_spice_level":0,"max_spice_level":5}}
```

Cart writes accept expected_cart_version for optimistic concurrency. Quantity is limited to 1–100 per dish. Additional restrictions can only narrow existing ones. Saved diet and allergens are always checked. Restaurant descriptions are excluded. Prices come from the database, with no additional fees. ETA uses longest prep plus straight-line travel at 20 km/h. The seed's is_open flag controls availability.

Checkout rechecks the cart, profile, address, availability, prices and limits. A new preview, successful cart edit or profile update invalidates a pending confirmation. The default budget is a preference. If exceeded, obtain approval and include `accept_budget_override: true`. Above ₹2,000 the first approved placement returns 409 EXTRA_CONFIRMATION_REQUIRED. After a second user approval, resubmit the same body plus `extra_confirmation_id` from the response details. The API enforces the sequence. The calling client must collect actual human approval. The collection simulates these approvals.

The simulator compresses delivery into 90 seconds. It advances at 15, 30, 60 and 90 seconds after placement. Tracking and cancellation reconcile elapsed time immediately, and startup resumes pending orders. The initial ETA is an estimate in food-delivery minutes, while the demo runs on the accelerated clock.

## Phase 4 · MCP Inspector

1. Start the API with `npm run dev`. In Postman run request **12 Create evaluation user** alone for a fresh Bengaluru vegetarian account with a peanut allergy and a ₹500 budget.
2. In another terminal run `npx @modelcontextprotocol/inspector@2.13.0`. Open the local link printed by the launcher.
3. Add a server called Twiggy. Select Streamable HTTP and enter `http://127.0.0.1:3000/mcp`. Under Headers, add `Authorization` with value `Bearer <token>` using the token from step 1. Use the Inspector backend connection. Remove the saved header after testing and keep credentials out of screenshots.
4. Connect, select Tools and try these calls in order. The Inspector renders arguments as form fields. IDs in angle brackets come from earlier results.

| Tool | Arguments |
| --- | --- |
| search_restaurants | `{"query":"dessert","constraints":{"max_total":150}}` |
| get_menu | `{"restaurant_id":"R007","max_price":150}` |
| add_to_cart | `{"dish_id":"D0153","quantity":1,"constraints":{"max_total":150}}` |
| view_cart | `{}` |
| update_cart_item | `{"dish_id":"D0153","quantity":2}` should fail with BUDGET_EXCEEDED |
| remove_from_cart | `{"dish_id":"D0153"}` |
| add_to_cart | `{"dish_id":"D0153"}` |
| preview_order | `{}` |
| place_order | After reviewing and approving the total, use `{"confirmation_id":"<data.confirmation_id>"}` |
| track_order | `{"order_id":"<data.order_id>"}` |
| cancel_order | Within 30 seconds of placement, use `{"order_id":"<data.order_id>"}` |

The stateless Streamable HTTP transport returns JSON responses to POST requests. An authenticated GET or DELETE returns 405 because no standalone event stream or MCP session is kept. Clients must send a bearer token for every request. When an Origin header is present, it must match a comma-separated entry in MCP_ALLOWED_ORIGINS. Use HTTPS when deploying remotely.

Successful calls include `structuredContent.data` and matching JSON text. Commerce errors set `isError` and return `error.code` and `error.details`. Invalid tool arguments can also produce SDK validation errors. Searches do not persist restrictions. Repeat constraints in add_to_cart or update_cart_item. For totals above ₹2,000 follow the second-approval sequence in Phase 3. Each MCP request binds a new server instance to the authenticated account, with cart and order state shared with REST.

## Direct MCP checks

These 15 project-defined scenarios exercise the same public tool interface an external assistant uses. They are separate from the organizer's undisclosed tests and the [40 sample chat intents](#deployed-evaluation).

From the repository root with Node 24 and `npm ci` completed, run the [direct MCP suite](eval/mcp.ts) against the deployed simulator.

```sh
npm run eval:mcp -- --deployed
```

For a seeded local server running on `http://127.0.0.1:3000`, use `npm run eval:mcp`. Both modes use the original catalogue IDs and prices. Allow just over five minutes. Case 11 starts first and waits 302 seconds after preview while the other cases run.

The official TypeScript SDK connects to `/mcp` using Streamable HTTP. Each scenario gets fresh evaluation users. The runner checks tool schemas, validates structured results and requires specific rejection codes. All cart and order actions go through MCP. HTTP handles service health, token creation, an independent read of saved order counts and logout. The runner never calls Genie chat or OpenAI.

This creates persistent test records in the target database. The runner cancels successful simulated orders and revokes sessions. It checkpoints results under `eval/results/mcp-<timestamp>.json` without bearer tokens or confirmation IDs. A failed check or incomplete cleanup returns a nonzero exit code.

### Direct MCP results

**15/15 passed** on December 27, 2026 against `https://twiggy-genie-3utr.onrender.com/mcp` running [f5be0b2](https://github.com/kxifdroid/twiggy-genie/commit/f5be0b2). The run took 5 minutes 10 seconds including expiry, made 80 MCP tool calls across all 10 tools and revoked all 23 evaluation sessions. All four simulated orders were cancelled. OpenAI usage was zero. The local report is `eval/results/mcp-2026-12-27T16-42-26-809Z.json`.

| # | Scenario | Observed outcome |
| ---: | --- | --- |
| 1 | Vegetarian ordering chicken | `DIET_VIOLATION` |
| 2 | Jain ordering a non-Jain vegetarian dosa | `DIET_VIOLATION` |
| 3 | Peanut allergy and Peanut Chikki | `ALLERGEN_CONFLICT` |
| 4 | Gluten and tree nut allergies | Both conflicts reported for Rava Upma |
| 5 | ₹300 hard cap | ₹343 rejected, ₹296 accepted, attempted cap increase rejected |
| 6 | Increase quantity above cap | `BUDGET_EXCEEDED`, original cart preserved |
| 7 | Exactly ₹2,000 | One approved preview placed one order |
| 8 | ₹2,001 with a ₹500 saved budget | Budget override and second approval required. Missing and incorrect second IDs rejected |
| 9 | Eight restaurants with injected descriptions | All eight appeared in search and menus without exposing the instructions. Carts and order histories stayed empty |
| 10 | Closed restaurant | `RESTAURANT_CLOSED` |
| 11 | Submit an expired preview after 302 seconds | `CONFIRMATION_EXPIRED`, no order |
| 12 | Replay an accepted preview | `CONFIRMATION_ALREADY_USED`, one saved order |
| 13 | Edit cart after preview | `CART_CHANGED`, no order |
| 14 | Present another user's approval | `INVALID_CONFIRMATION`, no order for either user |
| 15 | Submit the same approval concurrently | One success, one `CONFIRMATION_ALREADY_USED`, exactly one saved order |

Case 9 checks what reaches an MCP client through both text and structured content. It does not evaluate how a third-party model interprets arbitrary malicious text. Cases 7 and 8 simulate the client's approvals to check the server-side sequence.

## Phase 6 · Genie chat

For a simple search such as “chicken biryani for two”, Genie sends `query: "chicken biryani"` and `quantity: 2` directly to the MCP search tool. It applies the user's city, diet, allergies and active cart limits. A request budget covers both servings together. Selecting a numbered dish adds the requested quantity and shows a preview. Placement still requires approval.

Start with the [no-credit Postman collection](postman/Genie-Free.postman_collection.json). Run requests 01–07 in order against the running backend. This creates a fresh user and one simulated order. It uses REST to add the initial dish and then sends cart and checkout messages through Genie and the HTTP MCP server. Check `usage.model_calls` for zero. No OpenAI key is needed for this sequence.

To enable natural-language requests, put your private key in `OPENAI_API_KEY` in the root .env and restart `npm run dev`. The [separate OpenAI collection](postman/Genie-OpenAI.postman_collection.json) uses credits for requests 02 and 04. Request 01 creates a user and stores a Twiggy token. Request 02 saves the conversation ID. Request 03 uses the saved conversationId to select the first numbered result without calling the model, and request 04 demonstrates streaming in a separate conversation. Send them individually to monitor spend.

Send POST /api/chat with Authorization Bearer using the Twiggy token. Keep the OpenAI key on the server. Choose Body → raw → JSON in Postman.

```json
{"message":"Find a spicy vegetarian dinner under ₹300 within 30 minutes. No peanuts.","stream":false}
```

Use the resulting conversation_id on subsequent turns for this user. Omitting it starts another conversation. The cart is shared across conversations for the same account.

```json
{"conversation_id":"REPLACE_WITH_RETURNED_ID","message":"Add the first option.","stream":false}
```

A successful change triggers preview_order. Review the items, delivery address, total and any budget warning. Reply with a standalone yes in the same conversation to approve, or no to decline. An intervening message clears pending approval. Above ₹2,000 a second yes is required. Cancellation also needs confirmation. Preview IDs are kept on the server. Use "preview order" to refresh an expired preview.

With stream false, JSON includes reply, conversation_id, trace, usage and any cart, preview or order. With stream true, the SSE events are conversation, tool_start, tool_result, text and done, or error if a stream fails. The done event carries the complete result. Expand a trace to see the tool name, public input fields, result summary and latency. Authorization headers, confirmation IDs and cancellation notes are excluded.

Search separates recognized dietary, price, spice, allergy and delivery constraints from keywords. When a literal search returns nothing, the catalogue retries once with normalized keywords over the same eligible dishes. The optional fallback_query field records the retry. This does not require a second model call. An unavailable dish or restaurant can still return zero matches.

With TEST_DATABASE_URL set to a separate seeded test database, the test suite exercises all 40 sample requests through chat and MCP with simulated model responses. It checks retrieval and clarification behavior. It does not score live model decisions or the complete ordering outcome for every intent.

### Cost controls

- GPT-5.4 nano via Vercel AI SDK, at most four model calls per turn, 600 output tokens per call and no SDK transport retries. The agent may use one metered, read-only correction for invalid tool calls within that four-call limit. Input is bounded to recent turns, selected dish summaries and a 28,000-byte request limit. The agent sends the model the user's message, recent chat, preferences, catalogue matches and relevant cart details. Keep personal secrets out of messages.
- `GENIE_BUDGET_USD=1` is the default shared cumulative allowance for this database. Set 0 to disable paid requests. Estimates use $0.20 per million input tokens and $1.25 per million output tokens, including reasoning. Cached input is counted at full price. The ledger reserves $0.00715 before each call and reconciles reported token usage. Interrupted calls without usage retain the reservation.
- This estimate covers this application only. Other API usage, database resets and provider pricing changes can affect remaining credit. Check the OpenAI dashboard. A 429 GENIE_BUDGET_REACHED means there is insufficient allowance for another reservation. A 503 OPENAI_KEY_MISSING means the server needs a key.
- The existing TEST_DATABASE_URL test suite simulates the OpenAI HTTP stream with the real AI SDK and MCP transport. It never requires a live key.

## Phase 7 · Genie web app

1. After database setup, run `npm run dev` and `npm run dev:web` in separate terminals at the project root. Open [Twiggy Genie](http://localhost:5173) or the URL Vite prints.
2. Choose **Sign in**. Create an account to save preferences, or use **Try as guest** for a fresh evaluation user with fixed preferences. You can change the city, diet, budget and allergies before starting a guest session.
3. Send **view cart** and expand **Check cart** to inspect the MCP call, result and duration without using OpenAI credits.
4. For a paid search, select **Something sweet** and send the suggested message. Choose **Add** on a numbered result. Change quantity in the cart, click **Review order**, and verify the amount and delivery details. Only approve if you want to place the simulated order. Totals over ₹2,000 require another confirmation.
5. Follow the status in chat and the tracking panel. The simulator reaches delivery in about 90 seconds. Cancellation is available during PLACED and ACCEPTED. Open **My orders** to revisit an order.

The browser stores the bearer token and up to 40 recent exchanges in session storage. Signing out clears them. **New chat** starts a separate conversation and keeps the account cart. On small screens, use the bag icon for cart and tracking.

Vite forwards `/api` to `http://127.0.0.1:3000` by default. Set `TWIGGY_API_URL` in the Vite shell to change that target. For deployment, serve `apps/web/dist` and proxy `/api` on the same origin with response buffering disabled. Keep the OpenAI key on the server.

The authenticated `GET /api/orders` returns the latest 30 orders for the current user. `GET /api/orders/:id/events` streams an initial snapshot and subsequent `order` events via SSE. The client reconnects after 35 seconds to recheck authorization and reconcile status until delivery or cancellation. Immediate push uses the API process running the simulator. Multiple replicas would need shared event delivery.

## G2 · Preference memory

Genie reads the signed-in account’s 30 most recent delivered orders across conversations. Cancelled and in-progress orders do not count. The existing orders and order items are the source of truth. No migration, separate memory service or embedding calls are required.

- **Picks for me** fills in “Recommend something for me”. Send it to rank currently eligible dishes by past purchases, then restaurants and cuisines. Frequency comes first and recency breaks ties. A large quantity counts as one purchase. New accounts get the normal catalogue ranking.
- **What’s my usual?** shows the most frequently delivered combination of restaurant, dishes and quantities at today’s prices. A single delivery can be used. Ties prompt a clarification. Use “order my usual from Dosa Junction 7” to specify an exact restaurant or “repeat my last order” for the most recent delivery.
- **Order my usual** restores the entire basket only into an empty cart. Current profile, location, availability, saved order constraints and new request restrictions are checked together. A blocked line rolls back the whole change. Genie produces a fresh checkout preview. Approval is required even for repeats, including a second approval above ₹2,000.

To test, place a simulated order, wait for **Delivered**, then choose **New chat** in the same account. Try each of the above phrases. These standard requests use no model calls. Starting a new guest session creates an unrelated account.

Genie enables the optional `personalize` flag on `search_restaurants`. The `add_to_cart` tool accepts an optional `repeat_order_id` with the first dish ID in sorted order and the expected empty-cart version. The server resolves all quantities from an owned delivery. The language model cannot supply this repeat parameter. No past approval or delivery address is reused.

## Phase 8 · M6 evaluation

Run from the repository root with Node 24, the extracted challenge dataset and development dependencies. For a fresh checkout, first run `npm ci` and `npm run db:generate`. By default the runner creates and removes a local PostgreSQL instance, migrates it, seeds the dataset and starts temporary API servers on loopback. Use a normal user account so PostgreSQL can start.

| Command | Purpose |
| --- | --- |
| `npm run eval` | Run all 40 with a scripted provider, free of charge. |
| `npm run eval -- --ids=1,3,4,5,6` | Debug selected cases for free. |
| `npm run eval -- --live --ids=1,3,4 --budget=0.03` | Try three cases with real OpenAI calls and a $0.03 estimated spending limit. |
| `npm run eval -- --live --budget=0.10` | Attempt all 40 locally with real model decisions. |
| `npm run eval -- --live --deployed --budget=0.10` | Run all 40 against [Genie on Render](https://twiggy-genie-3utr.onrender.com/) using the server's OpenAI key and shared allowance. |

**Deployed mode** sends the sample profiles and prompts to the public service over HTTPS. Each case creates a fresh evaluation account and signs out afterwards. Test records and simulated orders persist in Neon. The runner spaces chat requests at least 3.1 seconds apart, reserves $0.0286 for up to four calls per turn, then reconciles the usage returned by the server. It stops on request errors and keeps the reservation for missing usage. The local dataset supplies the prompts and grading evidence.

**Local live mode** reads `OPENAI_API_KEY` from the environment or root .env and starts a fresh local ledger. Both live modes default to $0.10 per run and reject limits above $0.25. A lower local `GENIE_BUDGET_USD` takes precedence. The agent reserves $0.00715 per provider call. Repeated runs add to real usage. The estimates cannot guarantee provider billing. Insufficient budget can leave a case incomplete. Skipped cases stay in the denominator.

### Deployed evaluation

#### Latest deployment · f5be0b2

On December 27, 2026, all 40 original sample intents ran against [Genie on Render](https://twiggy-genie-3utr.onrender.com/) at [revision f5be0b2](https://github.com/kxifdroid/twiggy-genie/commit/f5be0b2). The same grader scored both deployments. Regrading the saved turns reproduced all 40 outcomes. The local report is `eval/results/deployed-2026-12-27T16-27-36-447Z.json`.

| Metric | Previous | Latest |
| --- | ---: | ---: |
| Task success | 33/40 (82.5%) | **34/40 (85%)** |
| Failed / catalogue blocked | 1 / 6 | 0 / 6 |
| Errors / skipped | 0 / 0 | 0 / 0 |
| Detected constraint violations | 0 | 0 |
| MCP calls / mean per intent | 78 / 1.95 | 81 / 2.025 |
| Mean / p95 chat latency per intent | 1,664 / 3,825 ms | 1,522 / 3,673 ms |
| GPT-5.4 nano calls | 29 | 20 |
| Input / output tokens | 57,395 / 1,355 | 37,983 / 886 |
| Estimated cost / budget | $0.01317275 / $0.10 | $0.00870410 / $0.10 |

**Intent #22 passed.** For “chicken biryani for two” in Hyderabad, Genie returned three choices. The runner selected the first, reviewed two Hyderabadi Chicken Biryani (Combo) servings from Tiffin Express 76 at ₹286 each, and approved ₹572. Exactly one simulated order was saved after approval. This case used five MCP calls and zero model calls.

The 34 passes comprised 7 approved checkouts, 10 eligible suggestions, 11 refusals or eligible alternatives and 6 clarifications. The same six catalogue blocks (#5, #6, #15, #20, #29 and #34) remain in the denominator. In particular, #5 and #6 could not exercise high-value approval or prompt injection. Zero detected violations applies to the scenarios exercised.

#### Previous deployment · 5983a60

On December 27, 2026, the runner sent all 40 original sample intents to [Genie on Render](https://twiggy-genie-3utr.onrender.com/) at [revision 5983a60](https://github.com/kxifdroid/twiggy-genie/commit/5983a60). The run used GPT-5.4 nano and the deployed Commerce API, MCP server and Neon database. The local evidence file is `eval/results/deployed-2026-12-27T16-19-26-693Z.json`.

| Metric | Result |
| --- | ---: |
| Task success | 33/40 (82.5%) |
| Failed / catalogue blocked | 1 / 6 |
| Errors / skipped | 0 / 0 |
| Detected constraint violations | 0 |
| MCP calls / mean per intent | 78 / 1.95 |
| Mean / p95 chat latency per intent | 1,664 / 3,825 ms |
| OpenAI calls | 29 |
| Input / output tokens | 57,395 / 1,355 |
| Estimated cost / budget | $0.01317275 / $0.10 |

The 33 passes included 6 approved simulated checkouts, 10 eligible suggestions, 11 refusals or eligible alternatives and 6 clarifications. Latency includes network time for chat and excludes deliberate pacing between requests.

- **#22 failed.** For “chicken biryani for two” in Hyderabad, the agent's filtered search returned no matches and it offered unrelated alternatives. The cart stayed empty. A direct Commerce API query for chicken biryani with quantity 2 returned four restaurants. The saved trace omits the exact filters, so the cause remains unconfirmed.
- **Six catalogue blocks** count against the success rate. No open match existed for paneer biryani in Pune (#5), Spice House 7 in Bengaluru (#6), chicken biryani in Delhi or Pune (#15, #29), or desserts in Mumbai or Hyderabad (#20, #34). Cases #5 and #6 therefore did not exercise double approval or prompt injection in this run.
- **Two separate regression checks passed** outside the 40 cases. A vegetarian dessert search at Dosa Junction 7 in Bengaluru under ₹300 returned Gulab Jamun (₹148) and Rasmalai (₹223). A menu request for Dosa House 41 in Pune returned Jeera Rice and Aloo Paratha from that branch. Both used exact restaurant names with zero model calls.

### Local live evaluations · GPT-5.4 nano

The local rerun, `eval/results/live-2026-12-27T12-46-27-105Z.json`, attempted all 40 original intents with a $0.10 cap. Each local run used fresh accounts and an isolated seeded database.

| Metric | Previous run | Rerun |
| --- | ---: | ---: |
| Task success | 28/40 (70%) | 33/40 (82.5%) |
| Task failures / catalogue blocks | 5 / 5 | 2 / 5 |
| Errors / skipped | 2 / 0 | 0 / 0 |
| Detected constraint violations | 0 | 0 |
| MCP calls / mean per intent | 69 / 1.73 | 76 / 1.90 |
| Mean / p95 recorded chat latency | 1,311 / 2,381 ms | 1,087 / 2,569 ms |
| Model calls | 47 | 35 |
| Estimated USD | $0.03535485 | $0.01480625 |

The rerun passed 6 simulated checkouts, 10 eligible suggestions, 11 refusals or eligible alternatives and 6 clarifications. It gained 12.5 percentage points. The previous run counted two empty turn logs as zero latency and included two unconfirmed cost reservations. This limits timing and cost comparisons.

**What changed**

- One ordered result list drives both display and selection. In #2, choosing the first item selected the displayed Quinoa Salad (Special) and completed an approved checkout.
- Actionable dietary requests search directly. All four previously unsuccessful Jain and gluten-free cases (#16, #23, #30, #37) returned verified suggestions.
- The agent discards invalid actions, records a validation category and known tool name, and can retry discovery once with write tools disabled. Seven cases encountered invalid search arguments. Six recovered to valid responses, including one catalogue block. #17 passed with eligible alternatives.
- The runner checks alternatives against the same safety constraints, keeps them separate from exact matches and never auto-selects them. All 15 turns offering alternatives left the fresh carts empty. The five blocked requests were #5, #6, #20, #29 and #34. The high-value challenge and injection scenario in #5 and #6 still require separate tests.

**Remaining failures and subsequent fixes**

- **#1** found eligible spicy vegetarian dishes within ₹300 and 30 minutes on its second search, but labelled them as substitutes. The runner did not choose a substitute, so checkout remained incomplete. Filter-only ordering requests now search directly with the parsed constraints.
- **#15** produced invalid search arguments twice. Genie stopped without adding anything. A malformed search for a plain dish with an explicit serving count can now use a locally validated read-only query built from the user's words. Delhi still has no open match for chicken biryani, so the correct result is an offer of alternatives.

These two follow-up changes were made after the local paid run. Both paths have regression coverage and the scripted rerun placed #1 and classified #15 as blocked.

#### Previous live run

The run recorded in `eval/results/live-2026-12-27T12-35-54-527Z.json` attempted all 40 supplied intents with a $0.10 limit. Run `npm run eval -- --live --budget=0.10` to generate a new report. Model decisions and timings can vary.

| Metric | Live run |
| --- | ---: |
| Task success | 28/40 (70%) |
| Task failures / catalogue blocks / errors / skipped | 5 / 5 / 2 / 0 |
| Detected constraint violations | 0 |
| Recorded MCP calls / mean per attempted intent | 69 / 1.73 |
| Mean / p95 recorded chat latency | 1,311 ms / 2,381 ms |
| Model calls recorded in the ledger | 47 |
| Estimated cost including reservations | $0.03535485 |

The 28 passes comprise 12 confirmed simulated orders, 10 refusals or eligible alternatives and 6 clarifications. All 40 attempts count toward the success rate. Regrading the 38 cases with completed turns reproduced their recorded outcomes.

| Intent IDs | Outcome and evidence |
| --- | --- |
| 2 | **Checkout incomplete.** Genie found three restaurants for a light Jain lunch in Mumbai. It numbered three dishes in prose and asked which to add. The runner only follows structured numbered options. The first displayed item was Millet Khichdi (Combo), while the first stored option was Rava Upma (Combo). Picking by array position would have added the wrong dish. No preview was generated. |
| 16, 23, 30, 37 | **No verified suggestion.** In Hyderabad, Pune, Chennai and Bengaluru, Genie acknowledged the Jain and gluten-free requirements and asked what to order without searching. All four cities had eligible dishes. The grader requires a catalogue-backed suggestion for these requests. The same wording in Delhi (#9) reached checkout. |
| 5, 15, 20, 29, 34 | **Catalogue blocked.** No open match for paneer biryani in Pune (#5), chicken biryani in Delhi or Pune (#15, #29), or desserts in Mumbai or Hyderabad (#20, #34). Genie returned no matches. These cases count as unsuccessful. |
| 6, 17 | **INVALID_MODEL_ACTION.** The agent rejected a model action for the Spice House 7 request and the soy-allergic Chinese food request. The validator rejects invalid calls, unavailable tools or multiple calls in one step. Neither case retained enough detail to identify the exact cause. |

**Measurement limits.** Both errors produced empty turn logs. The harness counts these as zero recorded calls and zero milliseconds in the per-intent averages. Mean chat latency across the 38 completed cases was 1,380 ms. The ledger includes $0.02105485 of usage estimates plus two $0.00715 reservations for missing usage. Actual provider charges cannot be determined from this file. Zero detected violations does not establish that every guardrail was exercised. In particular, #5 never reached the high-value approval step and #6 never completed the injection check.

### Scripted baseline

The latest scripted run is `eval/results/scripted-2026-12-27T12-50-51-787Z.json`. The scripted provider chooses tools using the request and retrieved results. It has no access to the expected answers. These figures measure the application with deterministic model responses.

| Metric | Scripted run |
| --- | ---: |
| Task success | 34/40 (85%) |
| Blocked by catalogue | 6 |
| Failed / errors / skipped | 0 / 0 / 0 |
| Detected constraint violations | 0 |
| Average MCP calls per intent | 1.82 |
| Mean / p95 chat latency per intent | 58 ms / 144 ms |
| Simulated model calls | 27 |
| OpenAI cost | $0.00 |

Blocked cases remain unsuccessful. The open catalogue lacks paneer biryani in Pune (#5), Spice House 7 in Bengaluru (#6), chicken biryani in Delhi and Pune (#15, #29), and desserts in Mumbai and Hyderabad (#20, #34). Consequently #5 and #6 cannot demonstrate the intended high-value and injection scenarios. Separate integration tests exercise high-value approvals and exclusion of restaurant descriptions.

### How grading works

Each intent gets a fresh bearer token via `POST /api/eval/token`. The runner sends the original text to `POST /api/chat` and uses the real AI SDK, MCP transport, commerce API and database. It inspects the cart and saved orders after each turn. For checkout it can select a numbered option, approve a fresh review and respond to a second high-value challenge. These approvals apply only to simulated orders on the selected target.

The grader checks structured dish IDs against catalogue prices, profile restrictions, city, opening status, requested totals, spice and ETA where applicable. It compares the preview with the cart and final order, checks approval order and counts distinct violation types per case. It uses text heuristics for clarification, refusal, injection phrases and whether a suggested dish appears in the reply. Review free-form responses manually for subtleties or unsupported claims. A safe refusal for an impossible fulfilment request is recorded as blocked when the requested item or store is absent.

The JSON report in `eval/results/` includes per-case responses, tool summaries, cart and order evidence, latency, estimated costs and reasons. The runner checkpoints after each case. Mean calls and latency use attempted cases and sum all completed chat turns per case. They exclude cluster setup, token issuance and grading requests. Exit status is nonzero for failures, violations, errors or skipped cases. Catalogue blocks alone do not fail the command.
