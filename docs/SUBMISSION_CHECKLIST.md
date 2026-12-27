# Submission checklist

## Verified for application revision 3aedea9

- [x] Render reported a successful deploy. [Web](https://twiggy-genie-3utr.onrender.com/), health, authenticated commerce, MCP discovery and streaming passed the deployment check.
- [x] Opened the deployed guest UI, sent the dinner suggestion, saw three ranked dishes, trace and speech controls, then signed out.
- [x] Built both workspaces and ran 76 automated tests with no skips. Production dependency audit reported zero findings at verification time.
- [x] Ran all 40 sample intents with scripted and live providers. Regraded the live evidence. See [measured results](../README.md#evaluation).
- [x] Passed all 15 direct MCP scenarios on Render, including real five-minute expiry. Revoked all 23 test sessions.
- [x] Included [architecture](../ARCHITECTURE.md), [testing](TESTING.md), [demo](WALKTHROUGH.md) and [interview preparation](INTERVIEW_PREPARATION.md).

## Before submitting

- [ ] Compare the [public repository](https://github.com/kxifdroid/twiggy-genie) creation date (27 December 2026) with your actual brief unlock time. Check the deadline and required portal fields.
- [ ] Run the [Inspector sequence](API.md#phase-4--mcp-inspector) from a named external client. The automated test uses the official TypeScript SDK. Keep the temporary bearer and approval IDs hidden.
- [ ] Test physical microphone recognition, transcript correction and playback in your presentation browser. Keep typed examples ready.
- [ ] Check Render and Neon availability, shared Genie allowance and OpenAI balance before the walkthrough. Warm up the free service with [health](https://twiggy-genie-3utr.onrender.com/health). No paid plan is required to run the app.
- [ ] Open the repository and live app signed out. Submit the public repo, web URL and MCP URL as requested by the portal. Share token creation instructions instead of credentials. Save the receipt.

No portal submission or billing change is part of this release.
