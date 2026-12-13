import { deepStrictEqual } from 'node:assert/strict'
import type { SupabaseClient } from './client.ts'
import { GridHistory } from './grid.ts'
import { Input } from './schema.ts'
import { dateUtil } from './utils/date.ts'
import { getRows, write } from './write.ts'

const token: Solaroid.Supabase.Access.Token = {
  id: 'token',
  kind: 'ingest',
  plant_id: 'plant',
  reads: {},
}

const energyPayload = {
    today: {
      production: 1,
      export: 2,
      consumption: { day: 3, night: 4 },
      import: { day: 5, night: 6 },
      losses: { day: 0.5, night: 0.25 },
    },
    thisMonth: {
      production: 10,
      export: 20,
      consumption: { day: 30, night: 40 },
      import: { day: 50, night: 60 },
      losses: { day: 1.5, night: 1.25 },
      monetary: {
        import: { day: 4.32, night: 2.16 },
      },
    },
} as const

Deno.test('missing green tariff writes complete zero-valued tariff row', () => {
  const rows = getRows(Input.parse(energyPayload), token, { uahUsd: 42.5, uahEur: 48.5 })

  deepStrictEqual(
    {
      day: rows.tariff.price_export_day,
      night: rows.tariff.price_export_night,
      taxes: rows.tariff.export_taxes,
    },
    { day: 0, night: 0, taxes: [] },
  )
  deepStrictEqual(
    { usd: rows.day.uah_usd_rate, eur: rows.day.uah_eur_rate },
    { usd: 42.5, eur: 48.5 },
  )
})

const span = { from: '2026-12-12T21:59:59.999999Z', until: '2026-12-12T22:00:00Z', state: 'off' }
const day = { date: '2026-12-12', from: span.from, until: span.until, spans: [span], missingPredecessor: true }
const snapshot = { recordedAt: '2026-12-12T22:01:00Z', days: [day] }

Deno.test('grid validation preserves UTC precision and allows the exclusive Kyiv midnight boundary', () => {
  const parsed = GridHistory.parse(snapshot)
  deepStrictEqual(parsed.days[0].spans, [{ ...span, until: '2026-12-12T22:00:00.000000Z' }])
  deepStrictEqual(parsed.days[0].missingPredecessor, true)
  for (const invalid of [
    { ...snapshot, days: [day, day] },
    { ...snapshot, days: [{ ...day, date: '2026-12-13' }] },
    { ...snapshot, days: [{ ...day, from: '2026-12-12T21:00:00Z' }] },
    { ...snapshot, days: [{ ...day, spans: [{ ...span, state: 'unavailable', confirmedStart: true }] }] },
    { ...snapshot, days: [{ ...day, from: '2026-12-12T21:59Z' }] },
    { ...snapshot, recordedAt: '2026-12-12T21:59:00Z' },
  ]) {
    deepStrictEqual(GridHistory.safeParse(invalid).success, false)
  }
})

Deno.test('only the first unconfirmed off boundary can be missing its predecessor', () => {
  const next = { from: day.until, until: '2026-12-12T22:00:30Z', state: 'off' }
  for (const days of [
    [{ ...day, spans: [{ ...span, state: 'on' }] }],
    [{ ...day, spans: [{ ...span, confirmedStart: true }] }],
    [{ ...day, missingPredecessor: undefined }, { ...day, date: '2026-12-13', ...next, spans: [next] }],
  ]) {
    deepStrictEqual(GridHistory.safeParse({ ...snapshot, days }).success, false)
  }
})

for (const variant of ['success', 'db-error', 'invalid', 'absent'] as const) {
  Deno.test(`grid ${variant} does not change energy writes`, async () => {
    const writes: string[] = []
    const gridWrites: unknown[] = []
    const client = {
      getLatestCurrencyRates: () => Promise.resolve({
        date: dateUtil.format.ymd(), updated_at: new Date().toISOString(), uah_usd_rate: 42, uah_eur_rate: 49,
      }),
      getLatestDamPriceUpdatedAt: () => Promise.resolve(new Date().toISOString()),
      upsertPlantRow: (table: string) => { writes.push(table) },
      upsertGridHistory: (plantId: string, value: unknown) => {
        gridWrites.push([plantId, value])
        if (variant === 'db-error') throw new Error('Grid RPC failed')
      },
    } as unknown as SupabaseClient
    const result = await write(new Request('https://example.test/ingest', {
      method: 'POST',
      body: JSON.stringify({
        ...energyPayload,
        ...(variant === 'absent' ? {} : { gridHistory: variant === 'invalid' ? { days: [] } : snapshot }),
      }),
    }), token, client)
    deepStrictEqual(writes, ['days', 'months', 'month_tariffs'])
    const attempted = variant === 'success' || variant === 'db-error'
    deepStrictEqual(gridWrites, attempted ? [[token.plant_id, GridHistory.parse(snapshot)]] : [])
    deepStrictEqual(result, { date: dateUtil.format.ymd(), ...(variant === 'absent' ? {} : { gridStored: variant === 'success' }) })
  })
}
