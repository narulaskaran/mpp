import { Mppx, Store, stripe, type tempo, type Transport } from 'mppx/server'
import Stripe from 'stripe'
import { isAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { FALLBACK_JOKE, PAYMENT_AMOUNT } from '@/lib/constants'
import { upstashStore } from '@/lib/upstash-store'

const stripeKey = process.env.STRIPE_SECRET_KEY
const networkId = process.env.STRIPE_PROFILE_ID
const recipient = process.env.TEMPO_DEPOSIT_ADDRESS
const operatorKey = process.env.MPP_SESSION_OPERATOR_KEY
const secretKey = process.env.MPP_SECRET_KEY

const jokes = [
  FALLBACK_JOKE,
  'Why did the developer go broke? They used up all their cache.',
  'Why do programmers prefer dark mode? Because light attracts bugs.',
  'Why was the math book sad? It had too many problems.',
  'What do you call a bear with no teeth? A gummy bear.',
]

function createPaymentHandler() {
  if (!stripeKey || !networkId || !recipient || !operatorKey || !secretKey) return
  if (!isAddress(recipient) || !/^0x[0-9a-fA-F]{64}$/.test(operatorKey)) return

  const { UPSTASH_REDIS_REST_URL: redisUrl, UPSTASH_REDIS_REST_TOKEN: redisToken, VERCEL, VERCEL_ENV } = process.env
  if ((!redisUrl || !redisToken) && (redisUrl || redisToken || VERCEL || VERCEL_ENV)) return

  const operator = privateKeyToAccount(operatorKey as `0x${string}`)
  const stripePayments = stripe.create({
    client: new Stripe(stripeKey),
    networkId,
    livemode: /^(sk|rk)_live_/.test(stripeKey),
    hostedFeePayer: true,
    store: redisUrl && redisToken
      ? upstashStore(redisUrl, redisToken, `mpp-demo:stream:${VERCEL_ENV ?? 'local'}:`)
      : Store.memory(),
  })

  const session = stripePayments.tempo.session({
    amount: PAYMENT_AMOUNT,
    unitType: 'joke',
    suggestedDeposit: '0.05',
    recipient: recipient as stripe.DepositAddress<'tempo'>,
    account: operator,
    operator: operator.address,
    sse: true,
    settlementSchedule: { amount: PAYMENT_AMOUNT },
  })

  return Mppx.create({
    secretKey,
    methods: [{
      ...session,
      // The Stripe factory's types don't preserve the transport selected by sse: true.
      transport: session.transport as Transport.Sse<tempo.Sse.SessionController>,
    }],
  }).tempo.session({})
}

const requirePayment = createPaymentHandler()

async function handle(request: Request): Promise<Response> {
  if (!requirePayment) {
    return Response.json({ error: 'Streaming payments are not configured' }, { status: 503 })
  }

  const payment = await requirePayment(request)
  if (payment.status === 402) return payment.challenge

  if (request.method === 'POST') {
    try {
      return payment.withReceipt()
    } catch (error) {
      if (!Mppx.isMissingReceiptResponseError(error)) throw error
      return Response.json({ error: 'Use GET to stream jokes' }, { status: 400 })
    }
  }

  return payment.withReceipt(async function* (stream) {
    for (const joke of jokes) {
      await stream.charge()
      yield joke
    }
  })
}

export { handle as GET, handle as POST }
