import { headers } from 'next/headers'
import PaywallClient from '@/components/paywall-client'

export default async function Home() {
  const headersList = await headers()
  const host = headersList.get('host') ?? 'localhost:3000'
  const protocol = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'http' : 'https'
  const baseUrl = `${protocol}://${host}`
  const streamingTestnet = !/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? '')
  return <PaywallClient baseUrl={baseUrl} streamingTestnet={streamingTestnet} />
}
