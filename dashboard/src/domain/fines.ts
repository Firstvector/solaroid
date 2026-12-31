const DAY_MS = 86_400_000
const PAYMENT_DAY = 25
const ANNUAL_INTEREST = 0.03
const PENALTY_RATE_MULTIPLIER = 2
// Supreme Court partial-month rule: a payment on days 1-15 skips that month's index, a later one does not.
const LAST_DAY_BEFORE_INDEX = 15
const KYIV_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' })

export interface MonthPayment {
  readonly id: string
  readonly month: string
  readonly sender: string
  /** ISO 8601 with offset. */
  readonly creditedAt: string
  readonly amountKop: number
  readonly description: string
  readonly uetr: string
}

export interface PaymentMonth {
  readonly month: string
  readonly payments: readonly MonthPayment[]
}

export interface PaymentsData extends FineRates {
  readonly months: readonly PaymentMonth[]
  /** Only the plant's Home Assistant token edits payments. The portal is read-only. */
  readonly canEdit: boolean
}

export type PaymentsAccess =
  /** No access, no commercial date, or a backend without payments. */
  | { readonly status: 'hidden' }
  | { readonly status: 'ready'; readonly data: PaymentsData }

/** Payments that arrived together with the dashboard data. */
export interface IncludedPayments {
  readonly access: PaymentsAccess
  /** When the request was sent, in epoch milliseconds. */
  readonly requestedAt: number
}

/** NBU policy rate in percent, in effect from this date until the next entry. */
export interface KeyRate {
  readonly from: string
  readonly rate: number
}

export interface FineRates {
  readonly keyRates: readonly KeyRate[]
  readonly keyRatesUntil: string
  /** Consumer prices relative to the previous month, in percent change, by YYYY-MM. */
  readonly inflation: Readonly<Record<string, number>>
}

export interface FinePeriod {
  readonly from: string
  readonly to: string
  readonly days: number
  readonly principalKop: number
  readonly yearDays: number
  readonly keyRate?: number
}

export interface InflationStep {
  readonly month: string
  readonly change: number
}

export interface MonthFines {
  readonly dueKop: number
  readonly deadline: string
  readonly daysLate: number
  readonly isPaid: boolean
  /** Kyiv date of the payment that settled the month. */
  readonly paidOn?: string
  readonly interestKop: number
  readonly penaltyKop: number
  readonly inflationKop: number
  readonly totalKop: number
  readonly periods: readonly FinePeriod[]
  readonly inflationSteps: readonly InflationStep[]
  /** First month whose official index is needed but not published yet. */
  readonly pendingInflationMonth?: string
  /** True when a late day has no NBU rate, so the penalty is incomplete. */
  readonly isPenaltyIncomplete: boolean
}

function toDayNumber(date: string) {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS
}

function toDate(day: number) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

function shiftMonth(month: string, count: number) {
  const [year, index] = month.split('-').map(Number)
  return new Date(Date.UTC(year, index - 1 + count, 1)).toISOString().slice(0, 7)
}

function daysInYear(date: string) {
  const year = Number(date.slice(0, 4))
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365
}

export function kyivDate(value: Date | string) {
  return KYIV_DATE.format(new Date(value))
}

/**
 * The 25th of the month after the settlement month. A weekend moves it to Monday (Civil Code, Article 254(5)).
 * Public holidays do not move it, because they are working days under martial law.
 */
export function paymentDeadline(month: string) {
  const day = toDayNumber(`${shiftMonth(month, 1)}-${PAYMENT_DAY}`)
  const weekday = new Date(day * DAY_MS).getUTCDay()
  return toDate(day + (weekday === 6 ? 2 : weekday === 0 ? 1 : 0))
}

function keyRateOn(date: string, { keyRates, keyRatesUntil }: FineRates) {
  if (date > keyRatesUntil) return undefined
  let current: number | undefined
  for (const { from, rate } of keyRates) {
    if (from > date) break
    current = rate
  }
  return current
}

function latePeriods(principalOn: (date: string) => number, firstDay: number, lastDay: number, rates: FineRates) {
  const periods: FinePeriod[] = []

  for (let day = firstDay; day <= lastDay; day += 1) {
    const date = toDate(day)
    const principalKop = principalOn(date)
    if (principalKop === 0) break

    const yearDays = daysInYear(date)
    const keyRate = keyRateOn(date, rates)
    const last = periods.at(-1)

    if (last && last.principalKop === principalKop && last.keyRate === keyRate && last.from.slice(0, 4) === date.slice(0, 4)) {
      periods[periods.length - 1] = { ...last, to: date, days: last.days + 1 }
    } else {
      periods.push({ from: date, to: date, days: 1, principalKop, yearDays, keyRate })
    }
  }

  return periods
}

/** Joins neighbouring periods with the same formula. The 3% interest ignores the NBU rate, so its changes do not split it. */
export function joinPeriods(periods: readonly FinePeriod[], byKeyRate: boolean) {
  const joined: FinePeriod[] = []

  for (const period of periods) {
    const last = joined.at(-1)

    if (last && last.principalKop === period.principalKop && last.yearDays === period.yearDays
      && (!byKeyRate || last.keyRate === period.keyRate)) {
      joined[joined.length - 1] = { ...last, to: period.to, days: last.days + period.days }
    } else {
      joined.push(period)
    }
  }

  return joined
}

interface InflationResult {
  readonly lossKop: number
  readonly steps: readonly InflationStep[]
  readonly pendingMonth?: string
}

function inflationLoss(
  dueKop: number,
  credits: readonly { readonly date: string; readonly amountKop: number }[],
  deadline: string,
  today: string,
  inflation: FineRates['inflation'],
): InflationResult {
  const creditedBetween = (from: string, to: string) => credits
    .filter(({ date }) => date >= from && date <= to)
    .reduce((sum, { amountKop }) => sum + amountKop, 0)
  const firstMonth = shiftMonth(deadline.slice(0, 7), 1)
  const steps: InflationStep[] = []
  let principal = Math.max(0, dueKop - creditedBetween('', `${deadline.slice(0, 7)}-31`))
  let indexed = principal
  const settle = (amountKop: number) => {
    const applied = Math.min(amountKop, principal)
    principal -= applied
    indexed -= applied
  }

  for (let month = firstMonth; principal > 0 && month <= today.slice(0, 7); month = shiftMonth(month, 1)) {
    settle(creditedBetween(`${month}-01`, `${month}-${LAST_DAY_BEFORE_INDEX}`))
    if (principal === 0) break

    const change = inflation[month]
    // Later indices multiply this one, so the chain cannot continue past a gap.
    if (change === undefined) return { lossKop: Math.max(0, indexed - principal), steps, pendingMonth: month }

    indexed *= 1 + change / 100
    steps.push({ month, change })
    settle(creditedBetween(`${month}-${LAST_DAY_BEFORE_INDEX + 1}`, `${month}-31`))
  }

  return { lossKop: Math.max(0, indexed - principal), steps }
}

export function calculateFines({ month, payments }: PaymentMonth, dueKop: number, rates: FineRates, today: string): MonthFines {
  const credits = payments.map(({ creditedAt, amountKop }) => ({ date: kyivDate(creditedAt), amountKop }))
  const principalOn = (date: string) => Math.max(0, credits.reduce(
    (balance, credit) => credit.date <= date ? balance - credit.amountKop : balance,
    dueKop,
  ))
  const receivedKop = payments.reduce((sum, { amountKop }) => sum + amountKop, 0)
  const deadline = paymentDeadline(month)
  const periods = latePeriods(principalOn, toDayNumber(deadline) + 1, toDayNumber(today), rates)
  const inflation = inflationLoss(dueKop, credits, deadline, today, rates.inflation)
  const interestKop = Math.round(periods.reduce(
    (sum, { principalKop, days, yearDays }) => sum + principalKop * ANNUAL_INTEREST * days / yearDays,
    0,
  ))
  const penaltyKop = Math.round(periods.reduce(
    (sum, { principalKop, days, yearDays, keyRate = 0 }) =>
      sum + principalKop * PENALTY_RATE_MULTIPLIER * keyRate / 100 * days / yearDays,
    0,
  ))
  const inflationKop = Math.round(inflation.lossKop)

  return {
    dueKop,
    deadline,
    daysLate: periods.reduce((sum, { days }) => sum + days, 0),
    isPaid: receivedKop >= dueKop,
    paidOn: credits.map(({ date }) => date).sort().find((date) => principalOn(date) === 0),
    interestKop,
    penaltyKop,
    inflationKop,
    totalKop: interestKop + penaltyKop + inflationKop,
    periods,
    inflationSteps: inflation.steps,
    pendingInflationMonth: inflation.pendingMonth,
    isPenaltyIncomplete: periods.some(({ keyRate }) => keyRate === undefined),
  }
}

/** Accepts "6 067,72" and "6067.72". Returns whole kopiykas. */
export function parseHryvnias(value: string) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'))
  if (!match) return undefined
  const amountKop = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return amountKop > 0 ? amountKop : undefined
}

/** Accepts the reference with or without dashes. Returns the canonical lowercase form. */
export function parseUetr(value: string) {
  const hex = value.replace(/[\s-]/g, '').toLowerCase()
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : undefined
}

function kyivOffset(instant: Date) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Kyiv', timeZoneName: 'longOffset' })
    .formatToParts(instant)
    .find(({ type }) => type === 'timeZoneName')?.value
  return name?.replace('GMT', '') || '+00:00'
}

/** Converts a Kyiv wall-clock time, such as 2026-12-30T15:29, to ISO 8601 with its offset. */
export function kyivTimeToIso(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined
  const guess = new Date(`${value}:00+02:00`)
  if (Number.isNaN(guess.getTime())) return undefined
  return `${value}:00${kyivOffset(guess)}`
}

/** Converts an instant to a Kyiv wall-clock value for a datetime-local input. */
export function isoToKyivTime(value: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value)).map(({ type, value: part }) => [type, part]))
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}
