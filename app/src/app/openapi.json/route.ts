import { PAYMENT_AMOUNT } from '@/lib/constants'

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'MPP Demo API',
    version: '1.0.0',
    description: 'Machine-payable joke API. Pay with USDC.e on Tempo, or use x402 USDC on Base at /paid/stripe when configured.',
  },
  servers: [{ url: 'https://mpp-demo-eta.vercel.app' }],
  paths: {
    '/paid/onchain': {
      get: {
        operationId: 'getJokeOnchain',
        summary: 'Get an AI-generated joke via on-chain payment (Tempo network)',
        'x-payment-info': {
          required: true,
          protocol: 'MPP',
          accepts: [
            {
              network: 'tempo',
              asset: 'USDC.e',
              amount: PAYMENT_AMOUNT,
            },
          ],
        },
        responses: {
          '200': {
            description: 'Joke delivered after successful payment',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/JokeResponse' } } },
          },
          '402': { description: 'Payment required — see X-Payment-Required header' },
        },
      },
    },
    '/paid/stripe': {
      get: {
        operationId: 'getJokeStripe',
        summary: 'Get a joke via Stripe-backed MPP on Tempo or x402 on Base',
        'x-payment-info': {
          required: true,
          protocol: 'MPP',
          accepts: [
            {
              network: 'tempo',
              asset: 'USDC.e',
              amount: PAYMENT_AMOUNT,
            },
          ],
        },
        responses: {
          '200': {
            description: 'Joke delivered after successful payment',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/JokeResponse' } } },
          },
          '402': { description: 'Payment required — MPP challenge in X-Payment-Required; x402 challenge in Payment-Required when enabled' },
        },
      },
    },
  },
  components: {
    schemas: {
      JokeResponse: {
        type: 'object',
        properties: {
          joke: { type: 'string' },
          timestamp: { type: 'string', format: 'date-time' },
          successUrl: { type: 'string', format: 'uri' },
        },
        required: ['joke', 'timestamp', 'successUrl'],
      },
    },
  },
}

export async function GET() {
  return Response.json(spec, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=3600',
    },
  })
}
