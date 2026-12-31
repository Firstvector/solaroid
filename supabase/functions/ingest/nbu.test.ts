import { deepStrictEqual } from 'node:assert/strict'
import { Nbu } from './nbu.ts'

const now = new Date('2026-12-30T17:00:00Z')

function cpi(dt: string, value: number, overrides: object = {}) {
  return { dt, id_api: 'prices_price_cpi_', mcrd081: 'Total', ku: null, tzep: 'PCPM_', value, ...overrides }
}

class Store implements Solaroid.Supabase.Nbu.Storage {
  readonly rates = new Map<string, number>()
  readonly changes = new Map<string, number>()

  getKeyRates(from: string) {
    return Promise.resolve([...this.rates].filter(([date]) => date >= from).map(([date, rate]) => ({ date: date as Solaroid.Supabase.Date.Ymd, rate })))
  }

  upsertKeyRates(records: readonly Solaroid.Supabase.Nbu.KeyRate[]) {
    for (const { date, rate } of records) this.rates.set(date, rate)
    return Promise.resolve()
  }

  getPriceChanges(from: string) {
    return Promise.resolve([...this.changes].filter(([month]) => month >= from).map(([month, change]) => ({ month: month as Solaroid.Supabase.Date.Ymd, change })))
  }

  upsertPriceChange({ month, change }: Solaroid.Supabase.Nbu.PriceChange) {
    this.changes.set(month, change)
    return Promise.resolve()
  }
}

function source(requests: string[], indices: Record<string, unknown[]>, keyRate: (dt: string) => number | undefined) {
  return ((input: string) => {
    const url = new URL(input)
    requests.push(url.pathname.split('/').at(-1) + url.search)
    if (url.pathname.endsWith('/inflation')) return Promise.resolve(Response.json(indices[url.searchParams.get('date')!] ?? []))

    const rows: object[] = []
    const day = (value: string) => Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`)
    for (let time = day(url.searchParams.get('start')!); time <= day(url.searchParams.get('end')!); time += 86_400_000) {
      const dt = new Date(time).toISOString().slice(0, 10).replaceAll('-', '')
      const value = keyRate(dt)
      // The live source returns days out of order and mixes three indicators.
      if (value !== undefined) rows.unshift({ dt, id_api: 'KEY_PolicyRate', value }, { dt, id_api: 'KEY_RateOvernightLoans', value: 99 })
    }
    return Promise.resolve(Response.json(rows))
  }) as typeof fetch
}

Deno.test('stores each index under the month it measures, one before the reported date', async () => {
  const store = new Store()
  const requests: string[] = []
  const fetcher = source(requests, {
    '202611': [cpi('20261101', 1.8), cpi('20261101', 9, { ku: '14' }), cpi('20261101', 9, { mcrd081: '01' }), cpi('20261101', 9, { tzep: 'PCCM_' })],
    '202612': [cpi('20261201', 1.3)],
  }, (dt) => dt < '20261023' ? 15 : 16)

  // August is due on September 25, so October is the first indexed month.
  const first = await new Nbu({ store, now, fetcher }).resolve('2026-08')
  deepStrictEqual(first, {
    keyRates: [{ from: '2026-09-01', rate: 15 }, { from: '2026-10-23', rate: 16 }],
    keyRatesUntil: '2026-12-30',
    inflation: { '2026-10': 1.8, '2026-11': 1.3 },
  })
  deepStrictEqual(requests, [
    'key?start=20260901&end=20261230&json',
    'inflation?period=m&date=202611&json',
    'inflation?period=m&date=202612&json',
  ])

  requests.length = 0
  deepStrictEqual(await new Nbu({ store, now, fetcher }).resolve('2026-08'), first)
  deepStrictEqual(requests, [])
})

Deno.test('leaves an unpublished month out and asks again later', async () => {
  const store = new Store()
  const requests: string[] = []
  const result = await new Nbu({ store, now, fetcher: source(requests, { '202611': [cpi('20261101', 1.8)] }, () => 16) }).resolve('2026-08')
  deepStrictEqual(result.inflation, { '2026-10': 1.8 })
  deepStrictEqual([...store.changes.keys()], ['2026-10-01'])
})

Deno.test('rejects an index reported for another month', async () => {
  const store = new Store()
  const result = await new Nbu({ store, now, fetcher: source([], { '202611': [cpi('20261001', 2.1)] }, () => 16) }).resolve('2026-08')
  deepStrictEqual(result.inflation, {})
  deepStrictEqual(store.changes.size, 0)
})

Deno.test('ends coverage at a gap and refetches from there', async () => {
  const store = new Store()
  const requests: string[] = []
  const partial = await new Nbu({ store, now, fetcher: source(requests, {}, (dt) => dt === '20261201' ? undefined : 16) }).resolve('2026-10')
  deepStrictEqual([partial.keyRates, partial.keyRatesUntil], [[{ from: '2026-11-01', rate: 16 }], '2026-11-30'])

  requests.length = 0
  const full = await new Nbu({ store, now, fetcher: source(requests, {}, () => 16) }).resolve('2026-10')
  deepStrictEqual(full.keyRatesUntil, '2026-12-30')
  deepStrictEqual(requests, ['key?start=20261201&end=20261230&json'])
})

Deno.test('serves stored data when the source is down', async () => {
  const store = new Store()
  store.rates.set('2026-12-01', 16)
  store.rates.set('2026-12-02', 16)
  const fetcher = (() => Promise.reject(new TypeError('offline'))) as typeof fetch
  deepStrictEqual(await new Nbu({ store, now, fetcher }).resolve('2026-11'), {
    keyRates: [{ from: '2026-12-01', rate: 16 }],
    keyRatesUntil: '2026-12-02',
    inflation: {},
  })
})

Deno.test('requests nothing before the first deadline month begins', async () => {
  const requests: string[] = []
  const result = await new Nbu({ store: new Store(), now, fetcher: source(requests, {}, () => 16) }).resolve('2026-12')
  deepStrictEqual(result, { keyRates: [], keyRatesUntil: '', inflation: {} })
  deepStrictEqual(requests, [])
})
