import { z } from 'zod'
import { dateUtil } from './utils/date.ts'

const API_URL = 'https://bank.gov.ua/NBUStatService/v1/statdirectory'
const REQUEST_TIMEOUT_MS = 10_000
const DAY_MS = 86_400_000
// Each response covers one month and all regions, so a long backfill continues on the next read.
const MAX_INFLATION_REQUESTS = 15

const KeyRates = z.array(z.object({
  dt: z.string().regex(/^\d{8}$/),
  id_api: z.string(),
  value: z.number(),
}))

const Inflation = z.array(z.object({
  dt: z.string(),
  id_api: z.string(),
  mcrd081: z.string().nullable(),
  ku: z.string().nullable(),
  tzep: z.string().nullable(),
  value: z.number().nullable(),
}))

interface Config {
  readonly store: Solaroid.Supabase.Nbu.Storage
  readonly now?: Date
  readonly fetcher?: typeof fetch
}

function shiftMonth(month: string, count: number): Solaroid.Supabase.Date.Ym {
  const [year, index] = month.split('-').map(Number)
  return new Date(Date.UTC(year, index - 1 + count, 1)).toISOString().slice(0, 7) as Solaroid.Supabase.Date.Ym
}

function nextDay(date: string): Solaroid.Supabase.Date.Ymd {
  return new Date(Date.parse(date) + DAY_MS).toISOString().slice(0, 10) as Solaroid.Supabase.Date.Ymd
}

function compact(value: string) {
  return value.replaceAll('-', '')
}

/** Keeps the dates on which the rate changed, up to the first day without data. */
function toRateChanges(from: Solaroid.Supabase.Date.Ymd, today: string, rates: ReadonlyMap<string, number>) {
  const keyRates: { from: string; rate: number }[] = []
  let keyRatesUntil = ''

  for (let date = from; date <= today; date = nextDay(date)) {
    const rate = rates.get(date)
    if (rate === undefined) return { keyRates, keyRatesUntil, missingFrom: date }
    if (keyRates.at(-1)?.rate !== rate) keyRates.push({ from: date, rate })
    keyRatesUntil = date
  }

  return { keyRates, keyRatesUntil }
}

/** Official NBU policy rates and consumer price changes, cached in the database. */
class Nbu {
  protected readonly config!: Required<Config>

  constructor(options: Config) {
    this.config = {
      ...options,
      now: options.now ?? new Date(),
      fetcher: options.fetcher ?? fetch,
    }
  }

  /** An unavailable source never fails the request. The result then ends where the stored data ends. */
  public async resolve(firstMonth: Solaroid.Supabase.Date.Ym) {
    const [keyRates, inflation] = await Promise.all([
      this.resolveKeyRates(`${shiftMonth(firstMonth, 1)}-01`),
      this.resolveInflation(shiftMonth(firstMonth, 2)),
    ])

    return { ...keyRates, inflation }
  }

  protected async resolveKeyRates(from: Solaroid.Supabase.Date.Ymd) {
    const { store, now } = this.config
    const today = dateUtil.format.ymd(now)
    const rates = new Map((await store.getKeyRates(from)).map(({ date, rate }) => [date, rate]))
    const stored = toRateChanges(from, today, rates)

    if (stored.missingFrom) {
      try {
        const records = await this.fetchKeyRates(stored.missingFrom, today)
        for (const { date, rate } of records) rates.set(date, rate)
        await store.upsertKeyRates(records)
      } catch (error) {
        console.error('NBU policy rate refresh failed', error)
      }
    }

    const { keyRates, keyRatesUntil } = toRateChanges(from, today, rates)
    return { keyRates, keyRatesUntil }
  }

  protected async resolveInflation(from: Solaroid.Supabase.Date.Ym) {
    const { store, now } = this.config
    const lastMonth = shiftMonth(dateUtil.format.ymd(now), -1)
    const changes = Object.fromEntries(
      (await store.getPriceChanges(`${from}-01`)).map(({ month, change }) => [month.slice(0, 7), change]),
    )
    let requests = 0

    for (let month = from; month <= lastMonth && requests < MAX_INFLATION_REQUESTS; month = shiftMonth(month, 1)) {
      if (changes[month] !== undefined) continue
      requests += 1

      try {
        const change = await this.fetchPriceChange(month)
        if (change === undefined) break
        changes[month] = change
        await store.upsertPriceChange({ month: `${month}-01`, change })
      } catch (error) {
        console.error('Consumer price refresh failed', error)
        break
      }
    }

    return changes
  }

  protected async fetchKeyRates(from: string, to: string) {
    const records = KeyRates.parse(await this.fetchJson(`key?start=${compact(from)}&end=${compact(to)}&json`))

    return records
      .filter(({ id_api, value }) => id_api === 'KEY_PolicyRate' && value > 0)
      .map(({ dt, value }) => ({
        date: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6)}` as Solaroid.Supabase.Date.Ymd,
        rate: value,
      }))
  }

  /** Undefined when the month is not published yet. */
  protected async fetchPriceChange(month: Solaroid.Supabase.Date.Ym) {
    // The source dates each index by the 1st of the month AFTER the one it measures.
    const reported = compact(shiftMonth(month, 1))
    const records = Inflation.parse(await this.fetchJson(`inflation?period=m&date=${reported}&json`))
    if (!records.length) return undefined

    const national = records.filter(({ dt, id_api, mcrd081, ku, tzep }) =>
      dt === `${reported}01` && id_api === 'prices_price_cpi_' && mcrd081 === 'Total' && ku === null && tzep === 'PCPM_')
    const change = national[0]?.value
    if (national.length !== 1 || typeof change !== 'number') throw new Error(`Unexpected consumer price data for ${month}`)

    return change
  }

  protected async fetchJson(path: string): Promise<unknown> {
    const response = await this.config.fetcher(`${API_URL}/${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`NBU request failed: ${response.status}`)
    return await response.json()
  }
}

export {
  Nbu,
}
