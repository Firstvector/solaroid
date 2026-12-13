import { deepStrictEqual, equal, rejects } from 'node:assert/strict'
import { SupabaseClient } from './client.ts'

const intervals: readonly Solaroid.Supabase.Grid.Interval[] = [
  {
    startedAt: '2026-12-10T20:00:00.123456+00:00',
    observedUntil: '2026-12-10T21:40:00+00:00',
    state: 'up',
    startsAtTransition: false,
    endKind: 'transition',
    timeZone: 'Europe/Kyiv',
  },
  {
    startedAt: '2026-12-10T21:40:00+00:00',
    observedUntil: '2026-12-10T23:45:00+00:00',
    state: 'down',
    startsAtTransition: true,
    endKind: 'open',
    timeZone: 'Europe/Kyiv',
  },
]

async function withGridSnapshot(
  revisions: readonly number[],
  check: (result: Promise<Solaroid.Supabase.Grid.Journal>) => Promise<void>,
) {
  const fetch = globalThis.fetch
  let page = 0
  let revisionRead = 0
  globalThis.fetch = (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    equal(url.searchParams.get('plant_id'), 'eq.plant')
    if (url.pathname.endsWith('/plant_grid_sync')) {
      return Promise.resolve(Response.json([{ revision: revisions[revisionRead++] }]))
    }
    equal(url.pathname.endsWith('/plant_grid_intervals'), true)
    equal(url.searchParams.get('order'), 'started_at.asc')
    equal(url.searchParams.get('started_at'), page ? 'gt.' + intervals[page - 1].startedAt : null)
    // Simulate a Data API row cap smaller than the requested page size.
    return Promise.resolve(Response.json(intervals.slice(page, ++page)))
  }
  try {
    await check(new SupabaseClient().getGridJournal('plant'))
    equal(page, intervals.length + 1)
    equal(revisionRead, 2)
  } finally {
    globalThis.fetch = fetch
  }
}

Deno.test('grid recovery pages all stored states without losing timestamp precision', async () => {
  await withGridSnapshot([123, 123], async (result) => deepStrictEqual(await result, { revision: 123, intervals }))
})

Deno.test('grid recovery rejects a snapshot spanning a concurrent sync', async () => {
  await withGridSnapshot([123, 124], (result) => rejects(result, /grid journal changed during read/))
})
