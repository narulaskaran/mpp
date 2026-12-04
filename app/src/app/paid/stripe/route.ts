import crypto from 'crypto'
import { withX402 } from '@x402/next'
import { Credential, Store } from 'mppx'
import { Mppx, stripe } from 'mppx/server'
import { tempoX402 } from 'mppx/x402/tempo'
import { after, NextResponse, type NextRequest } from 'next/server'
import Stripe from 'stripe'
import { FALLBACK_JOKE, PAYMENT_AMOUNT } from '@/lib/constants'
import { getX402DepositAddress, recordTempoPayout } from '@/lib/tempo-x402'
import { withX402Header } from '@/lib/x402'

export const maxDuration = 180

const stripeKey = process.env.STRIPE_SECRET_KEY
const networkId = process.env.STRIPE_PROFILE_ID
const livemode = /^(sk|rk)_live_/.test(stripeKey ?? '')

if (!stripeKey) {
  console.warn('[mpp] STRIPE_SECRET_KEY not set — Stripe payments disabled')
}
if (!networkId) {
  console.warn('[mpp] STRIPE_PROFILE_ID not set — SPT payments disabled')
}

const stripeClient = stripeKey
  ? new Stripe(stripeKey, { apiVersion: '2026-07-29.preview' as never })
  : null

const tempoStore = Store.memory()

const MPP_SECRET_KEY = process.env.MPP_SECRET_KEY ?? (() => { throw new Error('MPP_SECRET_KEY is required') })()

const tempoKey = process.env.TEMPO_API_KEY
const depositAddressId = process.env.STRIPE_X402_DEPOSIT_ADDRESS_ID
const x402Enabled = Boolean(livemode && tempoKey && depositAddressId)
let x402: Promise<ReturnType<typeof withX402> | undefined> | undefined

async function createX402Handler(client: Stripe, apiKey: string, addressId: string) {
  const payoutAddress = await getX402DepositAddress(client, addressId)
  const tempo = tempoX402({ apiKey, payoutAddress })
  tempo.server.onAfterSettle(async ({ result, requirements }) => {
    if (!result.success || !result.transaction) return
    const baseHash = result.transaction
    after(async () => {
      try {
        await recordTempoPayout(client, apiKey, { payoutAddress, baseHash, amount: requirements.amount })
      } catch (error) {
        console.error('[x402] Stripe recording failed for Base settlement', baseHash, error instanceof Error ? error.message : '')
      }
    })
  })
  return withX402(
    async request => jokeResponse(request, 'x402'),
    tempo.route({ price: `$${PAYMENT_AMOUNT}`, mimeType: 'application/json' }),
    tempo.server,
  )
}

async function getX402Payment(request: NextRequest) {
  if (!x402Enabled || !stripeClient || !tempoKey || !depositAddressId) {
    return Response.json({ error: 'x402 payments are not configured' }, { status: 503 })
  }
  const handler = await (x402 ??= createX402Handler(stripeClient, tempoKey, depositAddressId).catch(error => {
    x402 = undefined
    console.error('[x402] Could not configure the Stripe deposit address', error instanceof Error ? error.message : '')
    return undefined
  }))
  if (!handler) return Response.json({ error: 'x402 payments are unavailable' }, { status: 503 })

  const response = await handler(request)
  if (response.ok && !response.headers.has('payment-response') && !response.headers.has('x-payment-response')) {
    return Response.json({ error: 'Missing x402 payment receipt' }, { status: 502 })
  }
  return response
}

async function createPayToAddress(request: Request, client: Stripe): Promise<`0x${string}`> {
  const authHeader = request.headers.get('authorization')
  if (authHeader) {
    try {
      const credential = Credential.deserialize(authHeader)
      if (credential.challenge.method === 'stripe') {
        // SPT credential — stripe.charge handles this, no deposit address needed
        return '0x0000000000000000000000000000000000000000' as `0x${string}`
      }
      // Tempo credential returning after payment — mppx verifies on-chain payment
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const toAddress = (credential.challenge as any).request?.recipient as `0x${string}` | undefined
      if (!toAddress) throw new Error('No recipient in tempo credential')
      return toAddress
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (msg === 'No recipient in tempo credential') throw e
      // Credential parse error — fall through to create new PaymentIntent
    }
  }

  const amountInCents = Math.round(parseFloat(PAYMENT_AMOUNT) * 100)
  const pi = await client.paymentIntents.create({
    amount: amountInCents,
    currency: 'usd',
    payment_method_types: ['crypto'],
    payment_method_data: { type: 'crypto' },
    payment_method_options: {
      crypto: {
        mode: 'deposit',
        deposit_options: { networks: ['tempo'] },
      } as Stripe.PaymentIntentCreateParams.PaymentMethodOptions.Crypto,
    },
    confirm: true,
  })

  const details = (pi.next_action as unknown as { crypto_display_details?: { deposit_addresses?: Record<string, { address?: string }> } })?.crypto_display_details
  const address = details?.deposit_addresses?.tempo?.address
  if (!address) throw new Error('PaymentIntent returned no crypto deposit address')

  console.log(`[stripe-crypto] PI ${pi.id} -> ${address}`)
  return address as `0x${string}`
}

async function getMppPayment(request: Request): Promise<Response> {
  if (!stripeClient) throw new Error('STRIPE_SECRET_KEY not configured')
  const recipient = await createPayToAddress(request, stripeClient)
  const methods = stripe.create({
    client: stripeClient,
    networkId: networkId ?? '',
    livemode,
    hostedFeePayer: true,
    depositAddresses: { tempo: recipient },
    store: tempoStore,
  }).defaultMethods({ exclude: networkId ? [] : ['spt'] })

  const mppx = Mppx.create({
    // The Tempo deposit funds the existing PaymentIntent; don't record a second one.
    methods: methods.map(method => method.name === 'tempo' ? { ...method, onPaymentSuccess: () => {} } : method),
    secretKey: MPP_SECRET_KEY,
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const composeArgs: any[] = [
    ['tempo/charge', { amount: PAYMENT_AMOUNT, ...(livemode && { supportedModes: ['pull'] }) }],
    ...(networkId ? [['stripe/charge', { amount: PAYMENT_AMOUNT }]] : []),
  ]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await (mppx.compose as any)(...composeArgs)(request) as Awaited<ReturnType<ReturnType<typeof mppx.compose>>>

  if (result.status === 402) return withX402Header(result.challenge)

  let method = 'mpp'
  try {
    const authHeader = request.headers.get('authorization')
    if (authHeader) method = Credential.deserialize(authHeader).challenge.method
  } catch (err) {
    console.error('[stripe] failed to deserialize credential:', err)
  }

  return result.withReceipt(jokeResponse(request, method))
}

function jokeResponse(request: Request, method: string) {
  const { protocol, host } = new URL(request.url)
  const now = new Date().toISOString()
  const payload = { amount: PAYMENT_AMOUNT, method, ts: now, joke: FALLBACK_JOKE }
  const sig = crypto.createHmac('sha256', MPP_SECRET_KEY).update(JSON.stringify(payload)).digest('base64url')
  const token = Buffer.from(JSON.stringify({ ...payload, sig })).toString('base64url')

  return NextResponse.json({
    joke: FALLBACK_JOKE,
    timestamp: now,
    successUrl: `${protocol}//${host}/success?token=${token}`,
  })
}

export async function GET(request: NextRequest): Promise<Response> {
  if (request.headers.has('payment-signature') || request.headers.has('x-payment')) {
    return getX402Payment(request)
  }
  if (!x402Enabled || request.headers.has('authorization')) return getMppPayment(request)

  const [mpp, x402] = await Promise.allSettled([getMppPayment(request), getX402Payment(request)])
  const x402Challenge = x402.status === 'fulfilled' && x402.value.status === 402 ? x402.value : undefined
  const challenge = x402Challenge?.headers.get('payment-required')

  if (mpp.status === 'rejected') {
    if (x402Challenge && challenge) return x402Challenge
    throw mpp.reason
  }
  if (challenge) {
    mpp.value.headers.set('Payment-Required', challenge)
    mpp.value.headers.set('Cache-Control', 'no-store')
  }
  return mpp.value
}
