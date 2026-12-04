import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getX402DepositAddress, recordTempoPayout, tempoTransactionIfConfirmed } from './tempo-x402.ts'

const baseHash = `0x${'1'.repeat(64)}`
const tempoHash = `0x${'2'.repeat(64)}`
const payoutAddress = `0x${'3'.repeat(40)}`
const expected = { baseHash, payoutAddress, amount: '10000' }
const OUSD = '0x20c0000000000000000000006a37da5c996874be'

function settlement(overrides = {}) {
  return {
    amount: expected.amount,
    network: 'eip155:4217',
    settlement: { network: 'eip155:8453', transaction: baseHash },
    status: 'confirmed',
    to: payoutAddress,
    token: OUSD,
    transaction: tempoHash,
    ...overrides,
  }
}

test('pending Tempo payout waits for confirmation', () => {
  assert.equal(tempoTransactionIfConfirmed(settlement({ status: 'pending' }), expected), undefined)
})

test('confirmed Tempo payout records its Tempo hash with Stripe', async () => {
  const calls = []
  let lookups = 0
  const client = {
    rawRequest: async (...args) => {
      calls.push(args)
      return { status: 'succeeded' }
    },
  }

  await recordTempoPayout(
    client,
    'test-api-key',
    expected,
    async (input, init) => {
      assert.equal(input, `https://api.tempo.xyz/v1/x402/settlements/${baseHash}`)
      assert.equal(new Headers(init.headers).get('tempo-api-key'), 'test-api-key')
      lookups += 1
      if (lookups === 1) {
        assert.equal(calls.length, 0)
        return Response.json(settlement({ status: 'pending' }))
      }
      return Response.json(settlement())
    },
    async () => {},
  )

  assert.equal(lookups, 2)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [
    'POST',
    '/v1/payment_intents',
    {
      amount: 1,
      currency: 'usd',
      confirm: true,
      allowed_payment_method_types: ['crypto'],
      payment_method_data: { type: 'crypto' },
      payment_method_options: {
        crypto: {
          mode: 'transaction_verification',
          transaction_verification_options: { network: 'tempo', transaction_hash: tempoHash },
        },
      },
    },
    { apiVersion: '2026-05-27.preview', idempotencyKey: tempoHash, timeout: 20_000 },
  ])
})

test('does not record a Tempo payout to a different Stripe address', async () => {
  const calls = []
  const client = { rawRequest: async (...args) => calls.push(args) }

  await assert.rejects(
    recordTempoPayout(client, 'test-api-key', expected, async () =>
      Response.json(settlement({ to: `0x${'4'.repeat(40)}` })), async () => {}),
    /does not match the Stripe payout/,
  )
  assert.equal(calls.length, 0)
})

test('uses only a live Tempo Stripe deposit address that supports OUSD', async () => {
  const client = {
    rawRequest: async (...args) => {
      assert.deepEqual(args.slice(0, 2), ['GET', '/v1/crypto/deposit_addresses/dpaddr_demo'])
      return {
        id: 'dpaddr_demo',
        address: payoutAddress,
        livemode: true,
        network: 'tempo',
        supported_tokens: [{ token_contract_address: OUSD }],
      }
    },
  }

  assert.equal(await getX402DepositAddress(client, 'dpaddr_demo'), payoutAddress)
  await assert.rejects(
    getX402DepositAddress({ rawRequest: async () => ({
      id: 'dpaddr_demo',
      address: payoutAddress,
      livemode: false,
      network: 'tempo',
      supported_tokens: [{ token_contract_address: OUSD }],
    }) }, 'dpaddr_demo'),
    /must be a live Tempo address supporting OUSD/,
  )
})
