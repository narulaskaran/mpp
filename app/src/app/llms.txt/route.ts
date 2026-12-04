import { PAYMENT_AMOUNT } from '@/lib/constants'

const content = `# MPP Demo — Machine-Payable Joke API

> A demonstration of the Machine Payments Protocol (MPP).
> Pay a small fee to receive an AI-generated joke.

## Endpoints

- GET /paid/onchain — On-chain payment via Tempo network (USDC.e). Returns an AI-generated joke.
- GET /paid/stripe — Stripe-backed MPP payment on Tempo or, when enabled, x402 USDC on Base settled in OUSD to Stripe.

## How to pay

1. Send a GET request to a paid endpoint with no credentials.
2. Read the HTTP 402 challenge: MPP uses X-Payment-Required; x402 uses Payment-Required when enabled.
3. Follow the selected protocol: send an MPP credential in Authorization or an x402 credential in Payment-Signature.
4. On success you receive HTTP 200 with the joke payload.

## Payment details

- Amount: $${PAYMENT_AMOUNT} USD equivalent per joke
- On-chain: USDC.e on Tempo network
- /paid/stripe x402: USDC on Base, settled as OUSD to a Stripe Tempo deposit address

## Discovery

- OpenAPI spec: /openapi.json
- Agent card: /.well-known/agent-card.json

## More info

Protocol docs: https://mpp.dev
`

export async function GET() {
  return new Response(content, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
