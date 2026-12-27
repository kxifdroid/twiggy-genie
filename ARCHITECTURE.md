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

## Identity and ordering

The server stores hashes of session tokens and scopes data to the authenticated user. Web sessions manage profiles and issue revocable MCP tokens. The evaluation endpoint creates a fresh isolated account. Both REST and MCP call the same commerce functions. Search excludes closed stores and filters by city, diet, allergens, budget and requested ETA before preference ranking. Restaurant descriptions stay out of agent responses.

Cart writes serialize per customer. A preview snapshots the current cart, price, address and constraints. The agent keeps approval IDs server-side and accepts a separate explicit approval. Placement revalidates the snapshot transactionally. Orders above ₹2,000 require another approval. A repeat order goes through the same checks.

## Streaming and failures

Chat emits conversation, tool, text and completion events. The server reserves an estimated usage allowance before each model request. SDK retries are disabled. At most one correction may request read-only discovery tools. The model has no placement tool.

The simulator advances orders using elapsed time and stored history. Tracking streams reconcile on reconnect. The worker resumes active orders after startup. Immediate update notifications are process-local. Multiple replicas would require a shared event bus and coordinated scheduling.

## Verification

Use the seeded test database and automated tests described in the [README](README.md). The evaluation harness creates its own disposable PostgreSQL cluster. The deployment smoke check exercises the public routes without placing orders or using OpenAI.
