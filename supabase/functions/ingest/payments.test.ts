import { deepStrictEqual, ok, rejects } from 'node:assert/strict'
import { ZodError } from 'zod'
import { SupabaseClient } from './client.ts'
import { ForbiddenError, UnprocessableError } from './errors.ts'
import { payments, withPayments } from './payments.ts'

const now = new Date('2026-12-30T17:00:00Z')
const portalUser: Solaroid.Supabase.Access.Token = { id: 'user', kind: 'auth', plant_id: 'bondas', reads: { bondas: [] } }
const plantToken: Solaroid.Supabase.Access.Token = { id: 'token', kind: 'ingest', plant_id: 'bondas', reads: { levched: [] } }
const payment = {
  id: '7ce62e90-1e9d-4220-879f-84620c96096f',
  month: '2026-09',
  sender: 'DTEK',
  creditedAt: '2026-12-30T15:29:00+02:00',
  amountKop: 606_772,
  description: 'ЗТ 09.26р',
  uetr: '97ed4827-7b6f-4491-a06f-b548d5a7512d',
}

function fakeClient(commercialDate: string | undefined = '2026-07-10') {
  const calls: unknown[][] = []
  const record = (name: string, result?: unknown) => (...args: unknown[]) => {
    calls.push([name, ...args])
    return Promise.resolve(result)
  }
  const client = {
    getCommercialDate: () => Promise.resolve(commercialDate || undefined),
    getPaymentMonths: record('getPaymentMonths', []),
    getKeyRates: () => Promise.resolve([]),
    getPriceChanges: () => Promise.resolve([]),
    upsertKeyRates: () => Promise.resolve(),
    upsertMonthPayment: record('upsertMonthPayment'),
    deleteMonthPayment: record('deleteMonthPayment'),
  } as unknown as SupabaseClient
  return { calls, client }
}

function get(query = 'payments=1') {
  return new Request(`https://example.test/ingest?${query}`)
}

function post(body: unknown, query = 'payments=1') {
  return new Request(`https://example.test/ingest?${query}`, { method: 'POST', body: JSON.stringify(body) })
}

const fetcher = (() => Promise.reject(new TypeError('offline'))) as typeof fetch
const actions = [{ action: 'save', payment }, { action: 'delete', id: payment.id }]

Deno.test('only the plant token can edit what both tokens read', async () => {
  const empty = { keyRates: [], keyRatesUntil: '', inflation: {}, months: [] }
  const { calls, client } = fakeClient()
  deepStrictEqual(await payments(get(), plantToken, client, { now, fetcher }), { payments: { ...empty, canEdit: true } })
  deepStrictEqual(await payments(get(), portalUser, client, { now, fetcher }), { payments: { ...empty, canEdit: false } })

  const readCalls = calls.length
  for (const body of actions) await rejects(payments(post(body), portalUser, client), ForbiddenError)
  deepStrictEqual(calls.length, readCalls)

  for (const body of actions) deepStrictEqual(await payments(post(body), plantToken, client), {})
  deepStrictEqual(calls.slice(readCalls).map(([name, plantId]) => [name, plantId]), [
    ['upsertMonthPayment', 'bondas'], ['deleteMonthPayment', 'bondas'],
  ])
})

Deno.test('payments stay closed for other plants and before the commercial date', async () => {
  const cases: [string, Solaroid.Supabase.Access.Token, string, string?][] = [
    ['a comparison plant of the token', plantToken, 'payments=1&plant=levched'],
    ['a plant the user cannot read', portalUser, 'payments=1&plant=levched'],
    ['a plant without a commercial date', plantToken, 'payments=1', ''],
  ]
  for (const [name, token, query, commercialDate] of cases) {
    const { calls, client } = fakeClient(commercialDate)
    await rejects(payments(get(query), token, client, { now, fetcher }), ForbiddenError, name)
    for (const body of actions) await rejects(payments(post(body, query), token, client), ForbiddenError, name)
    deepStrictEqual(calls, [], name)
  }
})

Deno.test('saves only complete payments within the commercial period', async () => {
  const { calls, client } = fakeClient()
  const send = (body: unknown) => payments(post(body), plantToken, client, { now })

  deepStrictEqual(await send({ action: 'save', payment }), {})
  deepStrictEqual(calls.splice(0), [['upsertMonthPayment', 'bondas', payment]])

  for (const change of [
    { description: ' ' }, { uetr: undefined }, { uetr: 'x' }, { sender: '' }, { amountKop: 0 }, { amountKop: 1.5 }, { creditedAt: '2026-12-30T15:29:00' }, { month: '2026-13' }, { plant_id: 'levched' },
  ]) {
    await rejects(send({ action: 'save', payment: { ...payment, ...change } }), ZodError, JSON.stringify(change))
  }
  await rejects(send({ action: 'other' }), ZodError)
  await rejects(send({ action: 'save', payment: { ...payment, month: '2026-06' } }), UnprocessableError)
  await rejects(send({ action: 'save', payment: { ...payment, creditedAt: '2026-12-30T19:01:00+02:00' } }), UnprocessableError)
  // Still September 30 in Kyiv, then the first minute of October.
  await rejects(send({ action: 'save', payment: { ...payment, creditedAt: '2026-09-30T20:59:00Z' } }), UnprocessableError)
  deepStrictEqual(calls, [])
  deepStrictEqual(await send({ action: 'save', payment: { ...payment, creditedAt: '2026-09-30T21:00:00Z' } }), {})
  calls.length = 0
  deepStrictEqual(calls, [])
})

Deno.test('leaves every other request to the regular handler', async () => {
  const { client } = fakeClient()
  const handler = withPayments(() => Promise.resolve({ regular: true }))
  deepStrictEqual(await handler(get('from=2026-12-01'), portalUser, client), { regular: true })
  await rejects(handler(post({ action: 'delete', id: payment.id }), portalUser, client), ForbiddenError)
})

Deno.test('adds payments to the dashboard data without failing or delaying it', async () => {
  const empty = { keyRates: [], keyRatesUntil: '', inflation: {}, months: [] }
  const include = (client: SupabaseClient, token = plantToken, query = 'include=payments', graceMs = 1_000) =>
    withPayments(() => Promise.resolve({ regular: true }), { now, fetcher, graceMs })(get(query), token, client)

  deepStrictEqual(await include(fakeClient().client), { regular: true, payments: { ...empty, canEdit: true } })
  deepStrictEqual(await include(fakeClient().client, portalUser), { regular: true, payments: { ...empty, canEdit: false } })
  deepStrictEqual(await include(fakeClient('').client), { regular: true, payments: null })
  deepStrictEqual(await include(fakeClient().client, plantToken, 'include=payments&plant=levched'), { regular: true, payments: null })

  const failed = { ...fakeClient().client, getPaymentMonths: () => Promise.reject(new Error('down')) } as unknown as SupabaseClient
  deepStrictEqual(await include(failed), { regular: true })
  const slow = { ...fakeClient().client, getPaymentMonths: () => new Promise(() => {}) } as unknown as SupabaseClient
  deepStrictEqual(await include(slow, plantToken, 'include=payments', 5), { regular: true })

  const broken = withPayments(() => Promise.reject(new Error('plant lookup failed')), { now, fetcher })
  await rejects(broken(get('include=payments'), plantToken, failed), /plant lookup failed/)
})

Deno.test('keeps bank details out of errors', async () => {
  const originalFetch = globalThis.fetch
  let code = '23505'
  globalThis.fetch = () => Promise.resolve(Response.json({
    code, message: 'constraint failed', details: `Key (plant_id, uetr)=(bondas, ${payment.uetr}) already exists.`, hint: null,
  }, { status: 409 }))
  try {
    const client = new SupabaseClient()
    await rejects(client.upsertMonthPayment('bondas', payment), new UnprocessableError('Duplicate UETR'))
    code = '23514'
    await rejects(client.upsertMonthPayment('bondas', payment), (error: Error) => {
      ok(!Deno.inspect(error, { depth: 10 }).includes(payment.uetr))
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})
