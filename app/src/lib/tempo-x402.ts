import { isAddress } from 'viem'
import Stripe from 'stripe'
import { url as tempoX402Url } from 'mppx/x402/tempo'

const STRIPE_API_VERSION = '2026-05-27.preview'
const TEMPO_NETWORK = 'eip155:4217'
const BASE_NETWORK = 'eip155:8453'
const OUSD_TOKEN = '0x20c0000000000000000000006a37da5c996874be'
// Leave one minute within the route's 180s limit for Stripe verification and retries.
const SETTLEMENT_TIMEOUT_MS = 120_000
const SETTLEMENT_POLL_INTERVAL_MS = 3_000
const TEMPO_REQUEST_TIMEOUT_MS = 5_000

type StripeDepositAddress = {
  id: string
  address: string
  livemode: boolean
  network: string
  supported_tokens: Array<{ token_contract_address: string }>
}

type TempoSettlement = {
  amount: string
  network: string
  settlement: { network: string; transaction: string | null }
  status: 'confirmed' | 'failed' | 'pending' | 'submitted'
  to: string
  token: string
  transaction: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export async function getX402DepositAddress(client: Stripe, addressId: string): Promise<`0x${string}`> {
  const value = await client.rawRequest(
    'GET',
    `/v1/crypto/deposit_addresses/${encodeURIComponent(addressId)}`,
    undefined,
    { apiVersion: STRIPE_API_VERSION, timeout: 10_000 },
  )
  if (!isRecord(value) || !Array.isArray(value.supported_tokens)) {
    throw new Error('Stripe returned an invalid x402 deposit address')
  }
  const address = value as unknown as StripeDepositAddress

  if (
    address.id !== addressId ||
    address.livemode !== true ||
    address.network !== 'tempo' ||
    !isAddress(address.address) ||
    !address.supported_tokens.some(token =>
      isRecord(token) &&
      typeof token.token_contract_address === 'string' &&
      token.token_contract_address.toLowerCase() === OUSD_TOKEN,
    )
  ) {
    throw new Error('Stripe x402 deposit address must be a live Tempo address supporting OUSD')
  }

  return address.address
}

export function tempoTransactionIfConfirmed(value: unknown, expected: {
  baseHash: string
  payoutAddress: string
  amount: string
}): string | undefined {
  if (!isRecord(value) || !isRecord(value.settlement)) {
    throw new Error('Tempo returned an invalid x402 settlement')
  }

  const settlement = value as unknown as TempoSettlement
  if (
    typeof settlement.settlement.network !== 'string' ||
    (settlement.settlement.transaction !== null && typeof settlement.settlement.transaction !== 'string') ||
    typeof settlement.network !== 'string' ||
    typeof settlement.token !== 'string' ||
    typeof settlement.to !== 'string' ||
    typeof settlement.amount !== 'string' ||
    typeof settlement.status !== 'string' ||
    settlement.settlement.network !== BASE_NETWORK ||
    settlement.settlement.transaction?.toLowerCase() !== expected.baseHash.toLowerCase() ||
    settlement.network !== TEMPO_NETWORK ||
    settlement.token.toLowerCase() !== OUSD_TOKEN ||
    settlement.to.toLowerCase() !== expected.payoutAddress.toLowerCase() ||
    settlement.amount !== expected.amount
  ) {
    throw new Error('Tempo x402 settlement does not match the Stripe payout')
  }

  if (settlement.status === 'failed') throw new Error('Tempo x402 payout failed')
  if (settlement.status === 'pending' || settlement.status === 'submitted') return undefined
  if (settlement.status !== 'confirmed') throw new Error('Tempo returned an unknown x402 settlement status')
  const transaction = settlement.transaction
  if (typeof transaction !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(transaction)) {
    throw new Error('Tempo x402 settlement has no valid Tempo transaction hash')
  }

  return transaction
}

export async function recordTempoPayout(
  client: Stripe,
  apiKey: string,
  expected: { payoutAddress: string; baseHash: string; amount: string },
  fetcher: typeof fetch = fetch,
  wait: (milliseconds: number) => Promise<void> = milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
): Promise<void> {
  const deadline = Date.now() + SETTLEMENT_TIMEOUT_MS

  while (Date.now() < deadline) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TEMPO_REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetcher(`${tempoX402Url}/settlements/${encodeURIComponent(expected.baseHash)}`, {
        headers: { 'tempo-api-key': apiKey },
        cache: 'no-store',
        signal: controller.signal,
      })
    } catch {
      response = new Response(null, { status: 504 })
    } finally {
      clearTimeout(timer)
    }

    if (response.ok) {
      const transaction = tempoTransactionIfConfirmed(await response.json(), expected)
      if (transaction) {
        const amountInTokenUnits = Number(expected.amount)
        const amountCents = Math.floor(amountInTokenUnits / 10_000)
        if (!Number.isSafeInteger(amountInTokenUnits) || amountCents < 1) {
          throw new Error('Tempo x402 amount is below Stripe minimum or too large')
        }

        const intent = await client.rawRequest('POST', '/v1/payment_intents', {
          amount: amountCents,
          currency: 'usd',
          confirm: true,
          allowed_payment_method_types: ['crypto'],
          payment_method_data: { type: 'crypto' },
          payment_method_options: {
            crypto: {
              mode: 'transaction_verification',
              transaction_verification_options: {
                network: 'tempo',
                transaction_hash: transaction,
              },
            },
          },
        }, {
          apiVersion: STRIPE_API_VERSION,
          idempotencyKey: transaction,
          timeout: 20_000,
        }) as { status?: string }

        if (intent.status !== 'succeeded') {
          throw new Error(`Stripe transaction verification returned ${intent.status ?? 'no status'}`)
        }
        return
      }
    } else if (![404, 429, 500, 502, 503, 504].includes(response.status)) {
      throw new Error(`Tempo x402 settlement lookup failed with HTTP ${response.status}`)
    }

    await wait(SETTLEMENT_POLL_INTERVAL_MS)
  }

  throw new Error(`Tempo x402 settlement confirmation timed out for Base transaction ${expected.baseHash}`)
}
