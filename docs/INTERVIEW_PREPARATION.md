# Walkthrough questions

**Why does the confirmation ID live in code?**

An assistant can misread an instruction or repeat a tool call. Commerce issues a five-minute ID for one user and one reviewed cart. Placement checks ownership, expiry, current state and consumption inside a transaction. A changed price or cart requires a fresh review. Genie keeps the ID away from the model. A third-party client must still collect genuine approval from its human user.

**How does Genie choose between asking and acting?**

“Make it two” is actionable with one identifiable line. With multiple plausible lines, Genie asks which one. For “swap the dosa for something less spicy”, it compares eligible menu alternatives first. A numbered answer applies the selected replacement only if the cart still matches. Buying, changing an active budget and cancelling are distinct decisions.

**Which evaluation changed the design?**

In an [earlier run](EVALUATION_HISTORY.md), #22 returned no options for “chicken biryani for two” in Hyderabad. A direct query with quantity two found four restaurants. The trace could not isolate the exact erroneous filter. Genie now separates the dish phrase from the serving count in this common pattern and carries quantity into the tool call. Two ₹286 servings cost ₹572. A hard limit below ₹572 would rule that basket out.

**Why report fewer than 40 successes?**

The catalogue cannot satisfy every city and dish combination. A refusal avoids fabrication but leaves a fulfilment task undone. We retain those tasks in the denominator. A separate violation count measures observed unsafe outcomes. The 15 MCP scenarios are our own regression cases. Only the organizer can score the hidden set.

**Could a restaurant or returning customer override the rules?**

Descriptions are excluded from discovery results. Reorders resolve owned delivered items against current data. Saved diet, allergen exclusions, open status and cart constraints apply on the server, including direct tool calls. Repeating a basket never copies an approval.

**Why keep one service? What breaks at scale?**

One service keeps the demo inexpensive and uses one origin. PostgreSQL preserves orders across restarts. Multiple replicas would need a shared event channel, coordinated simulation, distributed throttling and more efficient usage aggregation.

**How are costs controlled?**

Common edits and checkout are deterministic. The usage ledger reserves before every paid dispatch. The harness separately accounts for up to four calls per turn. Interrupted requests can keep conservative reservations. Pricing estimates and the provider invoice can differ.

**What would you improve next?**

Expand multilingual evaluation with real speech transcripts, measure ranking quality independently of constraint compliance, and add adversarial cases for stale conversations. Group orders would need participant permissions, per-person restrictions and a shared cart revision before checkout.
