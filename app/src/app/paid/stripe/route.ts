import crypto from 'crypto'
import { Credential, Store } from 'mppx'
import { Mppx, stripe } from 'mppx/server'
import Stripe from 'stripe'
import { FALLBACK_JOKE, PAYMENT_AMOUNT, STRIPE_PAYMENT_AMOUNT } from '@/lib/constants'
import { withX402Header } from '@/lib/x402'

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
  ? new Stripe(stripeKey, { apiVersion: '2026-03-04.preview' as never })
  : null

const tempoStore = Store.memory()

const MPP_SECRET_KEY = process.env.MPP_SECRET_KEY ?? (() => { throw new Error('MPP_SECRET_KEY is required') })()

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

export async function GET(request: Request): Promise<Response> {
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
    ...(networkId ? [['stripe/charge', { amount: STRIPE_PAYMENT_AMOUNT }]] : []),
  ]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await (mppx.compose as any)(...composeArgs)(request) as Awaited<ReturnType<ReturnType<typeof mppx.compose>>>

  if (result.status === 402) return withX402Header(result.challenge)

  const { protocol, host } = new URL(request.url)
  const now = new Date().toISOString()

  let method = 'mpp'
  try {
    const authHeader = request.headers.get('authorization')
    if (authHeader) method = Credential.deserialize(authHeader).challenge.method
  } catch (err) {
    console.error('[stripe] failed to deserialize credential:', err)
  }

  const amount = method === 'stripe' ? STRIPE_PAYMENT_AMOUNT : PAYMENT_AMOUNT
  const payload = { amount, method, ts: now, joke: FALLBACK_JOKE }
  const signingKey = process.env.MPP_SECRET_KEY
  const sig = signingKey
    ? crypto.createHmac('sha256', signingKey).update(JSON.stringify(payload)).digest('base64url')
    : null
  const token = Buffer.from(JSON.stringify({ ...payload, sig })).toString('base64url')

  return result.withReceipt(
    Response.json({
      joke: FALLBACK_JOKE,
      timestamp: now,
      successUrl: `${protocol}//${host}/success?token=${token}`,
    }),
  )
}
