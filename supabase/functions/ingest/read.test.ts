import { deepStrictEqual, rejects } from 'node:assert/strict'
import { ZodError } from 'zod'
import { SupabaseClient } from './client.ts'
import { ForbiddenError } from './errors.ts'
import { read } from './read.ts'

const token: Solaroid.Supabase.Access.Token = {
  id: 'token',
  kind: 'auth',
  plant_id: 'bondas',
  reads: { levched: [] },
}

Deno.test('DAM read bounds the month and returns the 24 cached UAH/kWh values in hour order', async () => {
  const originalFetch = globalThis.fetch
  const queries: string[][] = []
  const prices = Array.from({ length: 24 }, (_, hour) => hour / 100)
  const row = Object.fromEntries(prices.map((price, hour) => [`hour${hour + 1}`, price]).reverse())
  globalThis.fetch = (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    deepStrictEqual(url.pathname, '/rest/v1/dam_prices')
    queries.push(url.searchParams.getAll('date'))
    deepStrictEqual(url.searchParams.get('order'), 'date.asc')
    return Promise.resolve(Response.json([{ date: '2028-02-29', ...row, updated_at: 'ignored' }]))
  }
  try {
    const client = new SupabaseClient()
    const request = (query: string) => new Request(`https://example.test/ingest?${query}`)
    for (const month of ['', '2026', '2026-00', '2026-13', '2026-02-01']) {
      await rejects(read(request(`dam=${month}`), token, client), ZodError)
    }
    await rejects(read(request('dam=2028-02&plant=unassigned'), token, client), ForbiddenError)
    for (const kind of ['auth', 'ingest'] as const) {
      const result = await read(request('dam=2028-02'), { ...token, kind }, client)
      deepStrictEqual(result, { damPrices: [{ date: '2028-02-29', prices }] })
    }
    deepStrictEqual(queries, Array(2).fill(['gte.2028-02-01', 'lte.2028-02-29']))
  } finally {
    globalThis.fetch = originalFetch
  }
})

Deno.test('read includes documents for the token plant regardless of query', async () => {
  const includeDocuments: boolean[] = []
  const includeLocation: boolean[] = []
  const client = plantClient(includeDocuments, includeLocation)

  const data = await read(new Request('https://example.test/ingest?files=false'), token, client)

  if (includeDocuments.length !== 1 || includeDocuments[0] !== true) {
    throw new Error('token plant documents should be included')
  }
  if (includeLocation.length !== 1 || includeLocation[0] !== false) {
    throw new Error('auth plant location should require loc scope')
  }

  if (!('spendings' in data) || JSON.stringify(data.spendings) !== JSON.stringify(spendings)) {
    throw new Error('token plant spendings should preserve the ordered wire shape')
  }
})

Deno.test('read exposes spendings and documents of an assigned plant to portal users', async () => {
  const includeDocuments: boolean[] = []
  const includeLocation: boolean[] = []
  const client = plantClient(includeDocuments, includeLocation)

  const data = await read(new Request('https://example.test/ingest?plant=levched&files=true'), token, client)

  deepStrictEqual(includeDocuments, [true])
  if (includeLocation.length !== 1 || includeLocation[0] !== false) {
    throw new Error('assigned plant location should be excluded without loc scope')
  }

  deepStrictEqual('spendings' in data && data.spendings, spendings)
})

Deno.test('a raw token gets no documents of its comparison plants', async () => {
  const includeDocuments: boolean[] = []
  await read(new Request('https://example.test/ingest?plant=levched&files=true'), { ...token, kind: 'ingest' }, plantClient(includeDocuments, []))
  deepStrictEqual(includeDocuments, [false])
})

Deno.test('read includes comparison location with loc scope', async () => {
  const includeDocuments: boolean[] = []
  const includeLocation: boolean[] = []
  const client = plantClient(includeDocuments, includeLocation)
  const locToken: Solaroid.Supabase.Access.Token = {
    ...token,
    reads: { levched: ['loc'] },
  }

  await read(new Request('https://example.test/ingest?plant=levched&comparison=1'), locToken, client)

  if (includeDocuments.length !== 1 || includeDocuments[0] !== false) {
    throw new Error('loc scope should not expose plant documents')
  }
  if (includeLocation.length !== 1 || includeLocation[0] !== true) {
    throw new Error('loc scope should expose comparison location')
  }
})

Deno.test('raw ingest token keeps full location access to its own plant', async () => {
  const includeDocuments: boolean[] = []
  const includeLocation: boolean[] = []
  const client = plantClient(includeDocuments, includeLocation)
  const ingestToken: Solaroid.Supabase.Access.Token = {
    ...token,
    kind: 'ingest',
    reads: {},
  }

  await read(new Request('https://example.test/ingest'), ingestToken, client)

  if (includeLocation.length !== 1 || includeLocation[0] !== true) {
    throw new Error('raw own-plant access should include location')
  }

  await read(new Request('https://example.test/ingest?comparison=1'), ingestToken, client)
  deepStrictEqual(includeLocation, [true, true])
  deepStrictEqual(includeDocuments, [true, false])
})

Deno.test('comparison batch checks each plant and its location scope before reading snapshots with grid history', async () => {
  const documentReads: boolean[] = []
  const locationReads: boolean[] = []
  const gridReads: boolean[] = []
  const client = plantClient(documentReads, locationReads, gridReads)
  const scopedToken: Solaroid.Supabase.Access.Token = { ...token, reads: { levched: ['loc'] } }
  const request = (query: string) => new Request(`https://example.test/ingest?${query}`)

  await rejects(read(request('compare=bondas&compare=unassigned'), scopedToken, client), ForbiddenError)
  await rejects(read(request('compare='), scopedToken, client), ZodError)
  await rejects(read(request(Array(6).fill('compare=bondas').join('&')), scopedToken, client), ZodError)
  deepStrictEqual(documentReads, [])

  const result = await read(request('compare=levched&compare=bondas&compare=levched&files=true'), scopedToken, client)
  deepStrictEqual('comparison' in result && result.comparison?.map(({ plant }) => plant.id), ['levched', 'bondas'])
  deepStrictEqual(documentReads, [false, false])
  deepStrictEqual(locationReads, [true, false])
  deepStrictEqual(gridReads, [true, true])
})

Deno.test('comparison batch keeps successful plants when one read fails', async () => {
  const failure = new Error('fixture plant read failed')
  const client = {
    getPlant: (id: string) => id === 'levched' ? Promise.reject(failure) : Promise.resolve(plantData(id)),
  } as unknown as SupabaseClient
  const result = await read(new Request('https://example.test/ingest?compare=levched&compare=bondas'), token, client)
  deepStrictEqual('comparison' in result && result.comparison?.map(({ plant }) => plant.id), ['bondas'])
  await rejects(read(new Request('https://example.test/ingest?compare=levched'), token, client), failure)
})

Deno.test('read forbids document URLs for comparison plants', async () => {
  let requested = false
  const client = {
    getUploadFilePresignedUrl: () => {
      requested = true
      return Promise.resolve('https://storage.example.test/document')
    },
  } as unknown as SupabaseClient

  try {
    await read(
      new Request('https://example.test/ingest?plant=levched&document=levched/green-tariff-receipt/2026-05'),
      { ...token, kind: 'ingest' },
      client,
    )
    throw new Error('comparison document should be forbidden')
  } catch (error) {
    if (!(error instanceof ForbiddenError)) throw error
  }

  if (requested) {
    throw new Error('comparison document URL should not be requested')
  }
})

Deno.test('portal users open documents of assigned plants only, within the requested plant', async () => {
  const requested: string[] = []
  const client = {
    getUploadFilePresignedUrl: (path: string) => {
      requested.push(path)
      return Promise.resolve('https://storage.example.test/document')
    },
  } as unknown as SupabaseClient
  const open = (plant: string, owner = plant) =>
    read(new Request(`https://example.test/ingest?plant=${plant}&document=${owner}/green-tariff-receipt/2026-05`), token, client)

  deepStrictEqual(await open('levched'), { documentUrl: 'https://storage.example.test/document' })
  await rejects(open('unassigned'), ForbiddenError)
  await rejects(open('levched', 'unassigned'), ForbiddenError)
  deepStrictEqual(requested, ['levched/green-tariff-receipt/2026-05'])
})

Deno.test('read lists assigned plant ids for portal auth', async () => {
  const requestedPlantIds: string[][] = []
  const client = {
    getPlants: (plantIds: readonly string[]) => {
      requestedPlantIds.push([...plantIds])
      return Promise.resolve(plantIds.map((id) => ({ id })))
    },
  } as unknown as SupabaseClient

  const data = await read(new Request('https://example.test/ingest?plants=1'), token, client)

  if (JSON.stringify(requestedPlantIds) !== JSON.stringify([['bondas', 'levched']])) {
    throw new Error('portal plant list should contain assigned plant ids')
  }
  if (!('plants' in data) || JSON.stringify(data.plants) !== JSON.stringify([{ id: 'bondas' }, { id: 'levched' }])) {
    throw new Error('portal plant list should expose ids only')
  }
})

Deno.test('full assigned-plant reads include grid history independently of documents', async () => {
  const originalFetch = globalThis.fetch
  const gridReads: unknown[] = []
  const documentReads: string[] = []
  const gridDays = [{ date: '2026-12-13', spans: [], observedUntil: '2026-12-13T16:00:00Z' }]
  let failGridRead = false
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const table = url.pathname.split('/').at(-1)
    if (table === 'get_grid_history') {
      gridReads.push(JSON.parse(String(init?.body)))
      return Promise.resolve(failGridRead ? Response.json({ code: 'fixture', message: 'Missing RPC' }, { status: 404 }) : Response.json(gridDays))
    }
    if (table === 'month_docs') documentReads.push(table)
    return Promise.resolve(Response.json(table === 'plants'
      ? { id: url.searchParams.get('id')?.slice(3), launch_date: '2026-01-01' }
      : table === 'months' ? [{ date: '2026-12-01' }] : []))
  }
  try {
    const client = new SupabaseClient()
    const request = (params = '') => new Request(`https://example.test/ingest${params}`)
    const own = await read(request(), token, client)
    deepStrictEqual('gridDays' in own && own.gridDays, gridDays)
    deepStrictEqual('spendings' in own, true)
    deepStrictEqual('months' in own && own.months, [{ date: '2026-12-01', files: [] }])

    const assigned = await read(request('?plant=levched'), token, client)
    deepStrictEqual('gridDays' in assigned && assigned.gridDays, gridDays)
    deepStrictEqual('spendings' in assigned, true)
    deepStrictEqual('months' in assigned && assigned.months, [{ date: '2026-12-01', files: [] }])
    deepStrictEqual(documentReads, ['month_docs', 'month_docs'])

    for (const params of ['?plant=levched&gridHistory=0', '?granularity=2026-12-13']) {
      deepStrictEqual('gridDays' in await read(request(params), token, client), false)
    }
    for (const plantId of ['bondas', 'levched']) {
      const comparison = await read(request(`?plant=${plantId}&comparison=1&files=true&gridHistory=1`), token, client)
      deepStrictEqual('gridDays' in comparison, false)
      deepStrictEqual('spendings' in comparison, true)
      deepStrictEqual('months' in comparison && comparison.months, [{ date: '2026-12-01' }])
      deepStrictEqual('days' in comparison && comparison.days, [])
    }
    const batch = await read(request('?compare=bondas&compare=levched&files=true'), token, client)
    deepStrictEqual('comparison' in batch && batch.comparison?.map((snapshot) => ({
      id: snapshot.plant.id, months: snapshot.months, spendings: 'spendings' in snapshot, grid: 'gridDays' in snapshot && snapshot.gridDays,
    })), [
      { id: 'bondas', months: [{ date: '2026-12-01' }], spendings: true, grid: gridDays },
      { id: 'levched', months: [{ date: '2026-12-01' }], spendings: true, grid: gridDays },
    ])
    await rejects(read(request('?plant=unassigned&comparison=1'), token, client), ForbiddenError)
    // Only the query without gridHistory reads documents again. Comparisons never do.
    deepStrictEqual(documentReads, ['month_docs', 'month_docs', 'month_docs'])
    deepStrictEqual(gridReads, ['bondas', 'levched', 'bondas', 'levched'].map((id) => ({ p_plant_id: id })))

    failGridRead = true
    const degraded = await read(request('?plant=levched'), token, client)
    deepStrictEqual('gridDays' in degraded, false)
    deepStrictEqual('days' in degraded && degraded.days, [])
  } finally {
    globalThis.fetch = originalFetch
  }
})

const spendings: readonly Solaroid.Supabase.Plant.Spending.Record[] = [
  {
    id: 0,
    plant_id: 'bondas',
    date: '2025-06-28',
    type: 'initial',
    amount_usd: 10_000,
    created_at: '2025-06-28 00:00:00.000+00',
    updated_at: '2025-06-28 00:00:00.000+00',
  },
  {
    id: 1,
    plant_id: 'bondas',
    date: '2026-08-20',
    type: 'damage_replacement',
    amount_usd: 2_000,
    created_at: '2026-08-20 00:00:00.000+00',
    updated_at: '2026-08-20 00:00:00.000+00',
  },
  {
    id: 2,
    plant_id: 'bondas',
    date: '2026-08-20',
    type: 'improvement',
    amount_usd: 500,
    created_at: '2026-08-21 00:00:00.000+00',
    updated_at: '2026-08-21 00:00:00.000+00',
  },
]

function plantClient(includeDocuments: boolean[], includeLocation: boolean[], includeGridHistory?: boolean[]) {
  return {
    getPlant: (plantId: string, include = true, location = include, grid = true) => {
      includeDocuments.push(include)
      includeLocation.push(location)
      includeGridHistory?.push(grid)
      return Promise.resolve(plantData(plantId))
    },
    getPlantDataForGranularity: (plantId: string, _granularity: string, location = false) => {
      includeLocation.push(location)
      return Promise.resolve(plantData(plantId))
    },
  } as unknown as SupabaseClient
}

function plantData(id: string) {
  return {
    plant: {
      id,
      launch_date: '2026-01-01',
      commercial_date: '2026-01-01',
      created_at: '2026-01-01 00:00:00.000+00',
      updated_at: '2026-01-01 00:00:00.000+00',
    },
    days: [],
    months: [],
    tariffs: [],
    projection: null,
    spendings,
  }
}
