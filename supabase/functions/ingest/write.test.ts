import { deepStrictEqual, equal, rejects } from 'node:assert/strict'
import type { SupabaseClient } from './client.ts'
import { ForbiddenError } from './errors.ts'
import { type GridHistoryPatch, GridHistoryInput, Input } from './schema.ts'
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

const outage = {
  startedAt: '2025-11-30T21:30:00.000000Z',
  observedUntil: '2025-11-30T22:30:00.000000Z',
  state: 'down',
  startsAtTransition: true,
  endKind: 'transition',
  timeZone: 'Europe/Kyiv',
} as const
const patch = { revision: 1, removedStarts: ['2025-11-30T21:35:00.000000Z'], intervals: [outage] }

function gridRequest(body: unknown) {
  return new Request('https://example.test/ingest?plant=other-plant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

Deno.test('grid-only writes use the token plant and do not call telemetry services', async () => {
  const batches: [string, GridHistoryPatch][] = []
  const client = {
    syncGridHistory: (plantId: string, next: GridHistoryPatch) => {
      batches.push([plantId, next])
      return Promise.resolve()
    },
  } as unknown as SupabaseClient
  const body = { gridHistory: patch }
  deepStrictEqual(await write(gridRequest(body), token, client), { gridRevision: 1 })
  deepStrictEqual(await write(gridRequest(body), token, client), { gridRevision: 1 })
  deepStrictEqual(batches, [['plant', patch], ['plant', patch]])
})

Deno.test('grid-only writes are forbidden to auth tokens', async () => {
  await rejects(write(gridRequest({ gridHistory: patch }), { ...token, kind: 'auth' }, {} as SupabaseClient), ForbiddenError)
})

Deno.test('grid journal can only be uploaded to its bound plant', async () => {
  const body = { gridHistory: { ...patch, plantId: token.plant_id } }
  const writes: string[] = []
  const client = {
    syncGridHistory: (plantId: string) => {
      writes.push(plantId)
      return Promise.resolve()
    },
  } as unknown as SupabaseClient

  deepStrictEqual(await write(gridRequest(body), token, client), { gridRevision: 1 })
  await rejects(write(gridRequest(body), { ...token, plant_id: 'other-plant' }, client), ForbiddenError)
  deepStrictEqual(writes, [token.plant_id])
})

Deno.test('grid sync accepts deletion-only revisions and rejects invalid or overlapping spans', async () => {
  equal(GridHistoryInput.safeParse({ gridHistory: { ...patch, intervals: [] } }).success, true)

  let writes = 0
  const client = {
    syncGridHistory: () => {
      writes++
      return Promise.resolve()
    },
  } as unknown as SupabaseClient

  for (const gridHistory of [
    { ...patch, revision: 0 },
    { ...patch, intervals: [outage, outage] },
    { ...patch, removedStarts: [outage.startedAt] },
    { ...patch, intervals: [outage, { ...outage, startedAt: '2025-11-30T22:00:00.000000Z' }] },
    { ...patch, intervals: [{ ...outage, observedUntil: outage.startedAt }] },
    { ...patch, intervals: [{ ...outage, observedUntil: '2025-12-01T00:30:00.000000+02:00' }] },
    { ...patch, intervals: [{ ...outage, endKind: 'offline' }] },
    { ...patch, intervals: [{ ...outage, plant_id: 'other-plant' }] },
    { ...patch, plant_id: 'other-plant' },
    { ...patch, removedStarts: [], intervals: [] },
  ]) {
    await rejects(write(gridRequest({ gridHistory }), token, client), { name: 'ZodError' })
  }

  equal(writes, 0)
})
