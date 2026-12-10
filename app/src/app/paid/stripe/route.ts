import crypto from 'crypto'
import { Credential, Store } from 'mppx'
import { Mppx, stripe } from 'mppx/server'
import Stripe from 'stripe'
import { FALLBACK_JOKE, PAYMENT_AMOUNT } from '@/lib/constants'
import { withX402Header } from '@/lib/x402'

const stripeKey = process.env.STRIPE_SECRET_KEY
const networkId = process.env.STRIPE_PROFILE_ID
const depositAddress = process.env.TEMPO_DEPOSIT_ADDRESS
const secretKey = process.env.MPP_SECRET_KEY

if (!stripeKey || !networkId || !depositAddress || !secretKey) {
  throw new Error('STRIPE_SECRET_KEY, STRIPE_PROFILE_ID, TEMPO_DEPOSIT_ADDRESS, and MPP_SECRET_KEY are required')
}

const livemode = /^(sk|rk)_live_/.test(stripeKey)

const mppx = Mppx.create({
  secretKey,
  methods: stripe.create({
    client: new Stripe(stripeKey),
    networkId,
    livemode,
    hostedFeePayer: true,
    depositAddresses: { tempo: depositAddress },
    store: Store.memory(),
  }).defaultMethods(),
})

export const GET = async (request: Request): Promise<Response> => {
  const result = await mppx.compose(
    ['tempo/charge', { amount: PAYMENT_AMOUNT, ...(livemode && { supportedModes: ['pull'] }) }],
    ['stripe/charge', { amount: PAYMENT_AMOUNT }],
  )(request)

  if (result.status === 402) return withX402Header(result.challenge)

  const { protocol, host } = new URL(request.url)
  const now = new Date().toISOString()
  const method = Credential.fromRequest(request).challenge.method

  const payload = { amount: PAYMENT_AMOUNT, method, ts: now, joke: FALLBACK_JOKE }
  const sig = crypto.createHmac('sha256', secretKey).update(JSON.stringify(payload)).digest('base64url')
  const token = Buffer.from(JSON.stringify({ ...payload, sig })).toString('base64url')

  return result.withReceipt(
    Response.json({
      joke: FALLBACK_JOKE,
      timestamp: now,
      successUrl: `${protocol}//${host}/success?token=${token}`,
    }),
  )
}
