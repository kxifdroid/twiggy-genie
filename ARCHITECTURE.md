# Twiggy Genie architecture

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

## Runtime

The production build generates Prisma Client and bundles React with Vite. Express serves only the web build directory. One Node process owns the REST routes, authenticated MCP transport, agent and order simulator. The agent uses the server's loopback port for MCP calls, independent of the incoming Host header.

## Identity and persistence

A web session can edit a profile and issue or revoke MCP tokens. Evaluation profiles start as fresh users. Token hashes are stored server-side. Every MCP request authenticates a bearer, checks any supplied Origin and creates a stateless SDK server bound to the resolved user. Callers cannot select an owner in tool arguments. Chat forwards that user's authority over loopback. The model receives neither the bearer nor checkout credentials.

The [Prisma schema](prisma/schema.prisma) connects user accounts to sessions, addresses, carts, conversations and orders. Restaurant IDs connect dishes to the original catalogue. Cart items reference current dishes. Orders preserve item and price snapshots plus status history. Conversation messages also hold metering records. SQL migrations add checks and partial unique indexes. Use migrations to preserve them.

## Decisions in a conversation

1. Resolve the authenticated conversation. Normalize supported Hinglish and recognize direct commands. A dictated transcript stays editable in the browser until sent.
2. Identify a pending action, cart line or numbered choice. Ask one question when the target is ambiguous. An unrelated message clears pending checkout. Never interpret a standalone quantity edit as an approval.
3. Extract constraints and call the same MCP tools exposed to external clients. For less structured requests, the Vercel AI SDK asks GPT-5.4 nano for a bounded tool decision. The model has no placement tool. Tool results supply prices and available choices. Restaurant descriptions stay out of model context.
4. For substitutions, query the current restaurant with `replacing_dish_id`. Price the proposed basket after subtracting the replaced line. Compare against the original and bind options to the cart revision. A stale selection requires new choices. An atomic update preserves other lines.
5. Show the resulting preview and wait for approval. No, an intervening request, expiry or an invalidated snapshot stops that approval path.

The assistant message ID identifies a numbered recommendation list. The server stores its dish IDs, servings and constraints in the message’s JSON metadata. A card click includes the result ID and dish ID. The server checks the account, conversation and list membership, combines original and current restrictions, checks for duplicate lines and passes the current cart version to MCP. It never replays an old checkout or swap. Older messages that predate the metadata need a fresh search.

## Cart and checkout invariants

REST and MCP share [commerce services](apps/server/src/commerce). Discovery filters city, store status, dietary compatibility, allergens, spice, quantity, price and ETA. Travel uses straight-line distance at 20 km/h plus the longest preparation time. A normalized keyword retry searches the eligible set. Ranking cannot restore excluded dishes.

One active cart holds dishes from one store. Writes serialize by customer. Expected versions detect concurrent edits. Explicit limits persist with the basket and ordinary edits can only tighten them. Only an authenticated web user can explicitly revise an active cap with a matching version. Genie asks separately for this change. A profile budget is a warning threshold requiring explicit override. An active hard limit rejects an overrun.

```mermaid
stateDiagram-v2
  [*] --> Cart
  Cart --> Review: preview_order
  Review --> Cart: edit, decline or expire
  Review --> SecondApproval: approved and total above INR 2000
  Review --> Placed: approved and total at most INR 2000
  SecondApproval --> Placed: approve again
  SecondApproval --> Cart: edit, decline or expire
  Placed --> Accepted: 15 seconds
  Accepted --> Preparing: 30 seconds from placement
  Preparing --> OutForDelivery: 60 seconds from placement
  OutForDelivery --> Delivered: 90 seconds from placement
  Placed --> Cancelled
  Accepted --> Cancelled
```

The diagram shows the Genie interaction. Declining clears the pending action in that conversation. Commerce validates the five-minute confirmation ID independently. A new preview, successful cart edit or profile change invalidates the previous review. Placement rechecks ownership, address, catalogue, constraints, approval sequence and snapshot inside a transaction. It consumes approval once. External clients must show the review and obtain human consent themselves. A valid ID proves a protocol step, not what a person saw.

## Personalization and speech

The latest 30 delivered orders supply frequency and recency. An owned repeat resolves the whole combination into an empty cart or fails atomically. Current restrictions and saved order limits apply. Meal windows use Asia/Kolkata. Optional [Open-Meteo](https://open-meteo.com/) uses static city centres, a 15-minute cache and a 1.2-second timeout. Disabled or unavailable weather leaves meal ranking usable.

Native recognition and playback use browser services, which may process audio remotely. The optional cloud path requires an authenticated session and a fresh consent dialog. A same-origin AudioWorklet captures mono input. The page downsamples it to PCM16 WAV at 16 kHz. Stop or a 15-second cutoff uploads once. Cancellation aborts capture or the pending request. Audio already sent may still be processed.

POST /api/transcribe accepts only canonical WAV (0.25–15 seconds, up to 480,044 bytes), a consent header and a recording UUID. Under the common budget lock the server checks replay for that session and reserves $0.013 against all three allowances. A dedicated conversation holds metering metadata with the recording ID. Neither audio nor transcript is stored by this endpoint. Input tokens are conservatively costed at $3 per million, output at $5. Missing usage retains the reservation. Per-IP rate limit is six requests per minute. No automatic retry.

The endpoint returns text and usage only. Users edit and send a normal chat message separately. Only that action invokes the agent. Supported Hinglish and Devanagari expressions normalize before discovery. Unrecognized restrictions can require clarification. Browser accuracy varies. No speech service can guarantee that a spoken negation was transcribed.

## Delivery and recovery

Chat SSE reports conversation, tool start, result, text and completion or error. The public trace omits credentials. Stopping a stream does not roll back a committed action. Read the cart or order before retrying a mutation. Tracking opens a separate owner-scoped SSE stream with an initial snapshot. Reconnection rechecks authentication and reconciles elapsed time. Startup resumes unfinished orders. Immediate notifications are process-local. Multiple replicas would need shared event delivery and a coordinated simulator.

## Cost and failure boundaries

The optional personal key lives in the current React workspace. Authenticated chat and transcription requests carry it in X-Twiggy-OpenAI-Key with an allowlisted X-Twiggy-Chat-Model. Keep these headers out of proxy logs and monitoring. Use HTTPS in production. The key passes through the hosting infrastructure and application process, so users must trust both. No key is forwarded to MCP, placed in model prompts or stored in the usage ledger. Only OpenAI endpoints are allowed and provider redirects are disabled. Failed personal calls never retry against shared credentials.

Personal usage is recorded by model under a separate ledger scope. User and session caps apply across personal models. The shared allowance covers Twiggy-funded calls. Each personal key still goes through the same authentication, rate limits, cart constraints and approvals.

The usage ledger takes a PostgreSQL advisory lock, checks application, user and session estimates, and reserves $0.00715 per call before dispatch. It reconciles reported tokens, retaining the reservation on ambiguous loss of usage. The current session ID tags usage without storing a raw bearer. At most four calls per turn include any read-only correction. SDK retries are disabled. A quota rejection leaves deterministic cart reads available. Public evaluation users can consume shared allowance. These application estimates do not control other API key use.

See [testing](docs/TESTING.md) for isolated, direct MCP and live checks.
