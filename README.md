# mpp

Demo of both sides of [MPP](https://mpp.dev) — selling and buying machine payments in a single request cycle.

Pay to unlock a joke at [mpp-demo-eta.vercel.app](https://mpp-demo-eta.vercel.app).

## Endpoints

**`/paid/onchain`** — direct on-chain payment via Tempo (USDC.e). Payment received, then the server immediately spends it to call OpenAI via [mpp.dev/services](https://mpp.dev/services) to generate a fresh joke. Remaining balance sweeps to a personal wallet after each request.

**`/paid/stripe`** — MPP USDC.e via a Stripe deposit address on Tempo; also accepts x402 USDC on Base, settled in OUSD to a Stripe Tempo deposit address. $0.01 per joke.

**`/paid/stream`** — stream jokes for $0.01 each via a Stripe-backed Tempo session.

