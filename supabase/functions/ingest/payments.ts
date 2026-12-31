import { z } from 'zod'
import type { SupabaseClient } from './client.ts'
import { ForbiddenError, UnprocessableError } from './errors.ts'
import { Nbu } from './nbu.ts'
import { dateUtil } from './utils/date.ts'

const Month = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/)
const AmountKop = z.number().int().positive().max(100_000_000_000)
const Text = (max: number) => z.string().trim().min(1).max(max)

const Action = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    payment: z.object({
      id: z.string().uuid(),
      month: Month,
      sender: Text(200),
      creditedAt: z.string().datetime({ offset: true }),
      amountKop: AmountKop,
      description: Text(500),
      uetr: z.string().uuid(),
    }).strict(),
  }).strict(),
  z.object({ action: z.literal('delete'), id: z.string().uuid() }).strict(),
])

interface Options {
  readonly now?: Date
  readonly fetcher?: typeof fetch
}

function requestedPlant(request: Request, token: Solaroid.Supabase.Access.Token) {
  const plantId = new URL(request.url).searchParams.get('plant') || token.plant_id
  // Extra plants of a raw token are for energy comparison only and do not open their payments.
  const isAvailable = token.kind === 'auth' ? Object.hasOwn(token.reads, plantId) : plantId === token.plant_id
  if (!isAvailable) throw new ForbiddenError()
  return plantId
}

async function change(
  request: Request,
  client: SupabaseClient,
  plantId: string,
  commercialDate: string,
  now: Date,
) {
  const action = Action.parse(await request.json().catch(() => undefined))

  switch (action.action) {
    case 'save':
      if (action.payment.month < commercialDate.slice(0, 7)) {
        throw new UnprocessableError('Month is before the commercial period')
      }
      if (Date.parse(action.payment.creditedAt) > now.getTime()) throw new UnprocessableError('Credit time is in the future')
      if (dateUtil.format.ymd(new Date(action.payment.creditedAt)).slice(0, 7) <= action.payment.month) {
        throw new UnprocessableError('Credit time is before the month ends')
      }
      return client.upsertMonthPayment(plantId, action.payment)

    case 'delete':
      return client.deleteMonthPayment(plantId, action.id)
  }
}

/** The plant's Home Assistant token reads and edits payments. Portal users with access to the plant only read them. */
async function payments(
  request: Request,
  token: Solaroid.Supabase.Access.Token,
  client: SupabaseClient,
  { now = new Date(), fetcher }: Options = {},
): Promise<Solaroid.Supabase.Json> {
  const canEdit = token.kind === 'ingest'
  if (request.method !== 'GET' && !canEdit) throw new ForbiddenError()

  const plantId = requestedPlant(request, token)
  const commercialDate = await client.getCommercialDate(plantId)
  if (!commercialDate) throw new ForbiddenError()

  if (request.method !== 'GET') {
    await change(request, client, plantId, commercialDate, now)
    return {}
  }

  const firstMonth = commercialDate.slice(0, 7) as Solaroid.Supabase.Date.Ym
  const [months, rates] = await Promise.all([
    client.getPaymentMonths(plantId),
    // Unpaid months have no records here, so rates always cover the whole commercial period.
    new Nbu({ store: client, now, fetcher }).resolve(firstMonth),
  ])

  return { payments: { ...rates, months: months.filter(({ month }) => month >= firstMonth), canEdit } }
}

/** Sends payment requests past the regular handlers, which serve energy data. */
function withPayments(handler: Solaroid.Supabase.Http.Handler): Solaroid.Supabase.Http.Handler {
  return (request, token, client) => new URL(request.url).searchParams.has('payments')
    ? payments(request, token, client)
    : handler(request, token, client)
}

export {
  payments,
  withPayments,
}
