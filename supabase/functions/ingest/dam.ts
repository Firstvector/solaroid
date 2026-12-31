import { Dam as DamSchema } from './schema.ts'
import { dateUtil } from './utils/date.ts'
import { API_URL, DAM_API_HEADERS } from './config.ts'

const DAM_API_URL = new URL(`${API_URL.replace(/\/$/, '')}/dam`)
const kyivHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' })

interface Config {
  readonly store: Solaroid.Supabase.Dam.Storage
  readonly now?: Date
  readonly fetcher?: typeof fetch
}

function monthParam(date: Solaroid.Supabase.Date.Ymd): string {
  return `${date.slice(5, 7)}.${date.slice(0, 4)}`
}

class Dam {
  protected readonly config!: Required<Config>

  constructor(options: Config) {
    this.config = {
      ...options,
      now: options.now ?? new Date(),
      fetcher: options.fetcher ?? fetch,
    }
  }

  public async refreshPrices(): Promise<boolean> {
    if (Number(kyivHour.format(this.config.now)) < 12) return false

    const claim = await this.config.store.claimDamRefresh(dateUtil.format.ymd(this.config.now))
    if (!claim) return false

    const months = new Set(claim.dates.map(monthParam))
    const chunks = await Promise.all([...months].map(month => this.fetchMonth(month)))
    await this.config.store.upsertDamPrices(chunks.flat())
    // A valid response without tomorrow's prices also counts as a publication check.
    await this.config.store.completeDamRefresh(claim.claimed_at)

    return true
  }

  protected async fetchMonth(month: string): Promise<readonly Solaroid.Supabase.Dam.Record[]> {
    const url = new URL(DAM_API_URL)
    url.searchParams.set('date', month)

    const response = await this.config.fetcher(
      url,
      {
        headers: DAM_API_HEADERS,
        signal: AbortSignal.timeout(15_000),
      },
    )

    if (!response.ok) {
      throw new Error(`DAM fetch failed for ${month}: ${response.status}`)
    }

    return DamSchema
      .parse(await response.json())
      .result
      .map(
        (record) => record.prices.reduce(
          (accumulator, price, index) => {
            // The price is UAH/MWh. Converting to UAH/kWh.
            // @ts-expect-error ok for dynamic record creation.
            accumulator[`hour${index + 1}`] = price / 1000
            return accumulator
          },
          {
            date: record.date,
          },
        ) as unknown as Solaroid.Supabase.Dam.Record,
      )
  }
}

export {
  Dam,
}
