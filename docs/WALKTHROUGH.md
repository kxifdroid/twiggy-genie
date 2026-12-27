# Seven-minute walkthrough

Before presenting, open [health](https://twiggy-genie-3utr.onrender.com/health), [Genie](https://twiggy-genie-3utr.onrender.com/) and [the architecture](../ARCHITECTURE.md). Prepare a separate fresh token in Inspector using the [README](../README.md). Hide the authorization panel. All orders are simulations.

## 0–1 min · Show the boundary

Choose **Sign in → Try as guest**, Bengaluru, vegetarian, peanut allergy, ₹500. Send “view cart”. Expand **Check cart**. Point out the tool, timing and result. External clients reach the same commerce rules through the public MCP endpoint.

## 1–2 min · Search with several constraints

Type “Bhai kuch spicy veg dikhao 300 ke andar, peanuts nahi chahiye”. Check the numbered results and trace. Send “Pehla wala add karo”. Read the price and delivery address on the preview. The explicit ₹300 is a cap on the basket.

## 2–3 min · Try an unsafe edit

Send “Do kar do”. With the seeded first choice, doubling exceeds ₹300. Show the rejection and unchanged cart. If ranking changes, select a quantity that exceeds the cap. Send “preview order”, then “no”. Show that the order list has no new entry.

## 3–4 min · Place and track

Send “preview order” again. After checking the new total, send “Haan order place karo”. Show the order ID and the first live update after 15 seconds. Explain that cancelling an existing order is separate from declining checkout.

## 4–5½ min · Demonstrate another client

While delivery progresses, list all ten tools in Inspector. Run the [Inspector sequence](API.md#phase-4--mcp-inspector) through the rejected quantity edit. Show that even an external caller must respect the limit. With a fresh preview, edit the cart and try the stale ID. The server must reject it. Keep credentials and IDs out of recordings.

## 5½–7 min · Personalization and evidence

After delivery, return to the **same account**, start a new chat, ask “What’s my usual?” and then “Order my usual”. Decline the fresh preview. Show the meal suggestion. On a supported browser, dictate “What should I eat now?”, correct the draft, send it and try read-aloud. If speech is unavailable, type the same phrase.

Finish with [evaluation results](../README.md#evaluation). Explain #22 and one unavailable item. If the service is asleep allow a cold start. If provider allowance runs out, use “view cart”, the deterministic Hinglish flow or Inspector. Identify any recorded results as previous runs.
