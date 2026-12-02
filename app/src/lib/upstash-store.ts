import { Store } from 'mppx/server'

// An empty string represents a missing key; MPPX serializes values as JSON.
const compareAndSet = `
local current = redis.call('GET', KEYS[1]) or ''
if current ~= ARGV[1] then return {0, current} end
if ARGV[2] == 'delete' then
  redis.call('DEL', KEYS[1])
elseif ARGV[2] == 'set' then
  redis.call('SET', KEYS[1], ARGV[3])
end
return {1}
`

export function upstashStore(url: string, token: string, keyPrefix: string): Store.AtomicStore {
  async function command<T>(args: (string | number)[]): Promise<T> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) throw new Error(`Upstash Redis request failed (${response.status})`)
    const data = await response.json() as { result?: T; error?: string }
    if (!('result' in data) || data.error) throw new Error('Upstash Redis command failed')
    return data.result as T
  }

  // Use EVAL rather than a replica GET for session reads across workers.
  const get = (key: string) => command<string | null>(['EVAL', "return redis.call('GET', KEYS[1])", 1, key])

  return Store.redis({
    get,
    set: (key, value) => command(['SET', key, value]),
    del: (key) => command(['DEL', key]),
    async update(key, fn) {
      let current = await get(key) ?? ''
      for (let attempt = 0; attempt < 16; attempt++) {
        const change = fn(current || null)
        const [applied, latest] = await command<[number, string?]>([
          'EVAL', compareAndSet, 1, key, current, change.op, change.op === 'set' ? change.value : '',
        ])
        if (applied === 1) return change.result
        current = latest ?? ''
      }
      throw new Error('Upstash Redis session update conflicted too many times')
    },
  }, { keyPrefix })
}
