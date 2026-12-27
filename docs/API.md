# API and Postman guide

## Phase 2 API

Run `npm run dev` from the root. The server loads `DATABASE_URL` from the root .env. Import [the collection](../postman/Twiggy.postman_collection.json) in Postman and run the requests in order against `http://localhost:3000`. Each full run creates one signup, two evaluation accounts and two simulated orders in the configured database. Keep collection variables containing generated passwords and tokens private.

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

When comparing a replacement, pass replacing_dish_id to the menu to price the proposed cart without the original line. Search and menu accept query, city, restaurant_name, cuisine, min_rating (restaurant), max_price (unit price), quantity, limit and the following flat filters. For example, `GET /api/restaurants?query=dosa&max_total=400&max_eta_minutes=45&exclude_allergens=peanut,soy`. Searches are read-only. Repeat the current request's restrictions in the cart mutation's constraints object to persist them.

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

## Phase 6 · Genie chat

For a simple search such as “chicken biryani for two”, Genie sends `query: "chicken biryani"` and `quantity: 2` directly to the MCP search tool. It applies the user's city, diet, allergies and active cart limits. A request budget covers both servings together. Selecting a numbered dish adds the requested quantity and shows a preview. Placement still requires approval.

Start with the [no-credit Postman collection](../postman/Genie-Free.postman_collection.json). Run requests 01–07 in order against the running backend. This creates a fresh user and one simulated order. It uses REST to add the initial dish and then sends cart and checkout messages through Genie and the HTTP MCP server. Check `usage.model_calls` for zero. No OpenAI key is needed for this sequence.

To enable natural-language requests, put your private key in `OPENAI_API_KEY` in the root .env and restart `npm run dev`. The [separate OpenAI collection](../postman/Genie-OpenAI.postman_collection.json) uses credits for requests 02 and 04. Request 01 creates a user and stores a Twiggy token. Request 02 saves the conversation ID. Request 03 uses the saved conversationId to select the first numbered result without calling the model, and request 04 demonstrates streaming in a separate conversation. Send them individually to monitor spend.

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

Cumulative per-user and per-session allowances also apply. They default to $0.05 and $0.025 respectively.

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
