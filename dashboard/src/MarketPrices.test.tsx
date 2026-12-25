import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MarketHeatmap, MarketPriceChart, MarketPricesView } from './MarketPrices'
import { configureDashboardAccess, loadMarketPrices } from './data/supabase'
import { hourlyPriceStats, marketDates, marketToday, priceBand } from './domain/market-prices'

const prices = Array.from({ length: 24 }, (_, hour) => hour / 2)

it('renders Market prices inline with the Month view selected and no dialog controls', () => {
  const t = { marketPrices: 'Market prices', day: 'Day', month: 'Month', close: 'Close' }
  const html = renderToStaticMarkup(<MarketPricesView lang="en" t={t} refresh={0} onLoadingChange={() => {}} />)
  expect(html).toContain('<h2>Market prices</h2>')
  expect(html).toMatch(/aria-pressed="true"[^>]*>Month<\/button>/)
  expect(html).not.toContain('role="dialog"')
  expect(html).not.toContain('aria-label="Close"')
})

describe('day-ahead market', () => {
  it('uses Kyiv delivery dates and includes leap days and month boundaries', () => {
    expect(marketToday(new Date('2028-02-29T22:30:00Z'))).toBe('2028-03-01')
    expect(marketToday(new Date('2026-06-30T21:15:00Z'))).toBe('2026-07-01')
    expect(marketDates('2028-02')).toHaveLength(29)
    expect(marketDates('2026-12').at(-1)).toBe('2026-12-31')
  })

  it('distinguishes zero from missing and retains all hours across bands', () => {
    expect([undefined, 0, 2.999, 3, 6, 9, 12, 16].map(priceBand)).toEqual(['missing', 0, 0, 1, 2, 3, 4, 4])
    const dates = marketDates('2026-07')
    const html = renderToStaticMarkup(<MarketHeatmap lang="en" dayLabel="Day" dates={dates}
      selected={dates[0]} days={[{ date: dates[0], prices }]} onSelect={() => {}} />)
    expect(html.match(/data-hour=/g)).toHaveLength(31 * 24)
    expect(html.match(/data-band="missing"/g)).toHaveLength(30 * 24)
    expect(html).toContain('Jul 1 · 00:00–01:00 · 0.00 UAH/kWh')
    expect(html).toContain('Jul 31: No data')
  })

  it('shows the selected hour, min, mean and max in UAH per kWh', () => {
    expect(hourlyPriceStats(prices)).toMatchObject({ min: 0, minHour: 0, max: 11.5, maxHour: 23, average: 5.75 })
    const html = renderToStaticMarkup(<MarketPriceChart lang="uk" prices={prices} initialHour={23} />)
    expect(html.match(/<button/g)).toHaveLength(24)
    expect(html).toContain('23:00–24:00')
    expect(html).toContain('11,50 грн/кВт·г')
    expect(html).toContain('₴5,75')
    const { lower, upper } = hourlyPriceStats(prices.map(() => 0))
    expect(upper).toBeGreaterThan(lower)
  })

  it('fetches only the requested month, rejects incomplete days and preserves published zeroes', async () => {
    const date = '2026-07-02'
    const fetch = vi.fn(async (url: URL, init: RequestInit) => {
      expect(url.search).toBe('?dam=2026-07')
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture')
      return Response.json({ ok: true, damPrices: [{ date, prices }] })
    })
    configureDashboardAccess({ apiUrl: 'https://example.test/ingest', token: 'fixture' })
    vi.stubGlobal('fetch', fetch)
    try {
      expect(await loadMarketPrices('2026-07')).toEqual([{ date, prices }])
      for (const invalid of [{ date, prices: prices.slice(1) }, { date, prices: [...prices.slice(1), null] }, { date: '2026-08-01', prices }]) {
        fetch.mockResolvedValueOnce(Response.json({ ok: true, damPrices: [invalid] }))
        await expect(loadMarketPrices('2026-07')).rejects.toThrow()
      }
    } finally {
      vi.unstubAllGlobals()
      configureDashboardAccess({})
    }
  })
})
