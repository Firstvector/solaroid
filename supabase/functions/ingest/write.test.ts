import { deepStrictEqual, equal, rejects } from 'node:assert/strict'
import type { SupabaseClient } from './client.ts'
import { ForbiddenError } from './errors.ts'
import { GridHistoryInput, Input } from './schema.ts'
import { getRows, write } from './write.ts'

const token: Solaroid.Supabase.Access.Token = {
  id: 'token',
  kind: 'ingest',
  plant_id: 'plant',
  reads: {},
}

Deno.test('missing green tariff writes complete zero-valued tariff row', () => {
  const input = Input.parse({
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
  })

  const rows = getRows(input, token, { uahUsd: 42.5, uahEur: 48.5 })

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

const gridDay = { date: '2026-12-10', outageSeconds: 21_600, observedSeconds: 79_200 }

function gridRequest(body: unknown) {
  return new Request('https://example.test/ingest?plant=other-plant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

Deno.test('grid-only writes use the token plant and do not call telemetry services', async () => {
  const batches: (readonly Solaroid.Supabase.Grid.Day[])[] = []
  const client = {
    upsertGridDays: (rows: readonly Solaroid.Supabase.Grid.Day[]) => {
      batches.push(rows)
      return Promise.resolve()
    },
  } as unknown as SupabaseClient
  const body = { gridDays: [gridDay, { date: '2026-12-09', outageSeconds: 0, observedSeconds: 86_400 }] }

  deepStrictEqual(await write(gridRequest(body), token, client), { gridDaysStored: 2 })
  deepStrictEqual(await write(gridRequest(body), token, client), { gridDaysStored: 2 })
  deepStrictEqual(batches[0], [
    { plant_id: 'plant', date: '2026-12-10', outage_seconds: 21_600, observed_seconds: 79_200 },
    { plant_id: 'plant', date: '2026-12-09', outage_seconds: 0, observed_seconds: 86_400 },
  ])
  deepStrictEqual(batches[1], batches[0])
})

Deno.test('grid-only writes are forbidden to auth tokens', async () => {
  await rejects(write(gridRequest({ gridDays: [gridDay] }), { ...token, kind: 'auth' }, {} as SupabaseClient), ForbiddenError)
})

Deno.test('grid batch validation rejects invalid days and duplicate dates before writing', async () => {
  const valid = { gridDays: [{ date: '2026-10-25', outageSeconds: 90_000, observedSeconds: 90_000 }] }
  equal(GridHistoryInput.safeParse(valid).success, true)

  let writes = 0
  const client = {
    upsertGridDays: () => {
      writes++
      return Promise.resolve()
    },
  } as unknown as SupabaseClient

  for (const body of [
    { gridDays: [gridDay, { ...gridDay, date: '2026-02-30' }] },
    { gridDays: [{ ...gridDay, date: '0000-01-01' }] },
    { gridDays: [gridDay, gridDay] },
    { gridDays: [{ ...gridDay, observedSeconds: 100_000 }] },
    { gridDays: [{ ...gridDay, observedSeconds: 1 }] },
    { gridDays: [{ ...gridDay, outageSeconds: -1 }] },
    { gridDays: [{ ...gridDay, outageSeconds: 0.25 }] },
    { gridDays: [{ ...gridDay, outageSeconds: 0, observedSeconds: 0 }] },
    { gridDays: [{ ...gridDay, plant_id: 'other-plant' }] },
    { gridDays: [gridDay], plant_id: 'other-plant' },
    { gridDays: [] },
  ]) {
    await rejects(write(gridRequest(body), token, client), { name: 'ZodError' })
  }

  equal(writes, 0)
})
