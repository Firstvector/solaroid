import { deepStrictEqual, rejects } from 'node:assert/strict'
import { SupabaseClient } from './client.ts'
import { Dam } from './dam.ts'

function fullDay(value: number): number[] {
  return Array.from({ length: 24 }, (_, index) => value + index)
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

class FakeStore implements Solaroid.Supabase.Dam.Storage {
  readonly claims: string[] = []
  readonly completed: string[] = []
  missing: readonly Solaroid.Supabase.Date.Ymd[] = ['2026-07-20', '2026-07-21']
  rows: readonly Solaroid.Supabase.Dam.Record[] = []

  claimDamRefresh(today: Solaroid.Supabase.Date.Ymd) {
    this.claims.push(today)
    if (!this.missing.length) return Promise.resolve(undefined)
    const dates = this.missing
    this.missing = []
    return Promise.resolve({ claimed_at: '2026-07-20T09:00:00.123456+00:00', dates })
  }

  completeDamRefresh(claimedAt: string): Promise<void> {
    this.completed.push(claimedAt)
    return Promise.resolve()
  }

  upsertDamPrices(rows: readonly Solaroid.Supabase.Dam.Record[]): Promise<void> {
    this.rows = rows
    return Promise.resolve()
  }
}

Deno.test('DAM refresh converts UAH/MWh prices to UAH/kWh hour columns', async () => {
  const store = new FakeStore()
  let requestHeaders: Headers | undefined

  const refreshed = await new Dam({
    store,
    now: new Date('2026-07-20T12:00:00.000Z'),
    fetcher: (_url, init) => {
      requestHeaders = new Headers(init?.headers)
      return Promise.resolve(response({
        result: [{
          date: '2026-07-20',
          prices: fullDay(1000),
        }],
      }))
    },
  }).refreshPrices()

  if (!refreshed) throw new Error('missing cache skipped')
  if (requestHeaders?.get('Authorization') !== 'Basic dGVzdDp0ZXN0') {
    throw new Error('DAM Basic authorization missing')
  }
  if (requestHeaders?.get('CF-Access-Client-Id') !== 'test-client-id') {
    throw new Error('DAM Cloudflare Access client ID missing')
  }
  if (requestHeaders?.get('CF-Access-Client-Secret') !== 'test-client-secret') {
    throw new Error('DAM Cloudflare Access client secret missing')
  }
  if (store.rows.length !== 1) throw new Error('DAM row not upserted')
  if (store.rows[0].date !== '2026-07-20') throw new Error('date mismatch')
  if (store.rows[0].hour1 !== 1) throw new Error('hour1 mismatch')
  if (store.rows[0].hour24 !== 1.023) throw new Error('hour24 mismatch')
})

Deno.test('DAM refresh rejects invalid result rows', async () => {
  const invalidResponses = [
    { result: [{ date: '2026-07-20', prices: [1] }] },
    { result: [{ date: 'bad', prices: fullDay(1) }] },
    { result: [{ date: '2026-07-20', prices: [...fullDay(1).slice(0, 23), 'bad'] }] },
    { data: [] },
  ]

  for (const body of invalidResponses) {
    const store = new FakeStore()

    try {
      await new Dam({
        store,
        now: new Date('2026-07-20T12:00:00.000Z'),
        fetcher: () => Promise.resolve(response(body)),
      }).refreshPrices()
    } catch {
      if (store.rows.length) throw new Error('invalid response wrote rows')
      deepStrictEqual(store.completed, [])
      continue
    }

    throw new Error('invalid DAM response accepted')
  }
})

Deno.test('DAM checks start at Kyiv noon in summer and winter, never overnight', async () => {
  for (const [now, date] of [
    ['2026-07-20T08:59:59Z', undefined],
    ['2026-07-20T09:00:00Z', '2026-07-20'],
    ['2026-12-31T09:59:59Z', undefined],
    ['2026-12-31T10:00:00Z', '2026-12-31'],
    ['2026-12-31T22:00:00Z', undefined],
  ] as const) {
    const store = new FakeStore()
    store.missing = []
    const refreshed = await new Dam({
      store, now: new Date(now),
      fetcher: () => { throw new Error('skipped check fetched DAM') },
    }).refreshPrices()
    deepStrictEqual(store.claims, date ? [date] : [])
    deepStrictEqual(refreshed, false)
  }
})

for (const count of [3, 100]) {
  Deno.test(`DAM only the claim winner fetches for ${count} concurrent ingestions`, async () => {
    const store = new FakeStore()
    let calls = 0
    const results = await Promise.all(Array.from({ length: count }, () => new Dam({
      store,
      now: new Date('2026-07-20T09:00:00Z'),
      fetcher: () => {
        calls++
        return Promise.resolve(response({ result: [] }))
      },
    }).refreshPrices()))
    deepStrictEqual(results.filter(Boolean).length, 1)
    deepStrictEqual(calls, 1)
    // Tomorrow wasn't published. The successful check still starts the shared cooldown.
    deepStrictEqual(store.completed, ['2026-07-20T09:00:00.123456+00:00'])
    deepStrictEqual(store.rows, [])
  })
}

Deno.test('DAM fetches only next month when today is already cached at year end', async () => {
  const store = new FakeStore()
  store.missing = ['2027-01-01']
  const months: string[] = []
  await new Dam({
    store, now: new Date('2026-12-31T11:00:00Z'),
    fetcher: url => {
      months.push(new URL(String(url)).searchParams.get('date')!)
      return Promise.resolve(response({ result: [{ date: '2027-01-01', prices: fullDay(1) }] }))
    },
  }).refreshPrices()
  deepStrictEqual(store.claims, ['2026-12-31'])
  deepStrictEqual(months, ['01.2027'])
  deepStrictEqual(store.rows.map(row => row.date), ['2027-01-01'])
})

Deno.test('DAM refresh fetches current and next month on Kyiv month boundary', async () => {
  const store = new FakeStore()
  store.missing = ['2026-07-31', '2026-08-01']
  const urls: string[] = []

  await new Dam({
    store,
    now: new Date('2026-07-31T20:30:00.000Z'),
    fetcher: (url) => {
      const value = String(url)
      urls.push(value)
      return Promise.resolve(response({
        result: [{
          date: value.endsWith('08.2026') ? '2026-08-01' : '2026-07-31',
          prices: fullDay(1),
        }],
      }))
    },
  }).refreshPrices()

  deepStrictEqual(store.claims, ['2026-07-31'])
  if (urls.length !== 2) throw new Error(`wrong fetch count: ${urls.length}`)
  if (!urls[0].endsWith('?date=07.2026')) throw new Error(`wrong first URL: ${urls[0]}`)
  if (!urls[1].endsWith('?date=08.2026')) throw new Error(`wrong second URL: ${urls[1]}`)
})

Deno.test('DAM errors do not start the publication cooldown', async () => {
  const store = new FakeStore()
  await rejects(new Dam({
    store,
    now: new Date('2026-07-20T12:00:00.000Z'),
    fetcher: () => Promise.resolve(response({ ok: false }, 502)),
  }).refreshPrices(), /502/)
  deepStrictEqual(store.rows, [])
  deepStrictEqual(store.completed, [])

  store.missing = ['2026-07-21']
  store.upsertDamPrices = () => Promise.reject(new Error('DAM write failed'))
  await rejects(new Dam({
    store,
    now: new Date('2026-07-20T12:20:00.000Z'),
    fetcher: () => Promise.resolve(response({ result: [{ date: '2026-07-21', prices: fullDay(10) }] })),
  }).refreshPrices(), /DAM write failed/)
  deepStrictEqual(store.completed, [])
})

Deno.test('DAM storage handles an empty RPC result and completes only its own claim', async () => {
  const originalFetch = globalThis.fetch
  const claim = { claimed_at: '2026-07-20T09:00:00.123456+00:00', dates: ['2026-07-21'] }
  const calls: string[] = []
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    calls.push(`${request.method} ${url.pathname}`)
    if (request.method === 'POST') {
      deepStrictEqual(await request.json(), { p_today: '2026-07-20' })
      return Response.json(calls.length === 1 ? [claim] : [])
    }
    deepStrictEqual(url.searchParams.get('claimed_at'), `eq.${claim.claimed_at}`)
    deepStrictEqual(await request.json(), { checked_at: claim.claimed_at })
    return new Response(null, { status: 204 })
  }
  try {
    const client = new SupabaseClient()
    deepStrictEqual(await client.claimDamRefresh('2026-07-20'), claim)
    deepStrictEqual(await client.claimDamRefresh('2026-07-20'), undefined)
    await client.completeDamRefresh(claim.claimed_at)
    deepStrictEqual(calls, [
      'POST /rest/v1/rpc/claim_dam_refresh',
      'POST /rest/v1/rpc/claim_dam_refresh',
      'PATCH /rest/v1/dam_refresh',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})
