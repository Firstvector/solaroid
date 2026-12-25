import { calendarPeriods } from './date-range'

const kyivDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function marketToday(now = new Date()) {
  return kyivDate.format(now)
}

export function marketDates(month: string) {
  const first = `${month}-01`
  const last = new Date(`${first}T00:00:00Z`)
  last.setUTCMonth(last.getUTCMonth() + 1, 0)
  return calendarPeriods([first, last.toISOString().slice(0, 10)], 'daily')
}

export const priceBands = [3, 6, 9, 12] as const

export function priceBand(price: number | undefined) {
  if (price === undefined) return 'missing'
  const band = priceBands.findIndex(limit => price < limit)
  return band === -1 ? priceBands.length : band
}

export function hourlyPriceStats(prices: readonly number[]) {
  const min = Math.min(...prices)
  const max = Math.max(...prices)
  const average = prices.reduce((sum, price) => sum + price, 0) / prices.length
  const step = Math.max(1, Math.ceil((Math.max(max, 0) - Math.min(min, 0)) / 3))
  const lower = Math.floor(Math.min(0, min) / step) * step
  const upper = Math.max(0, lower + 3 * step, Math.ceil(max / step) * step)
  const ticks = Array.from({ length: (upper - lower) / step + 1 }, (_, index) => upper - index * step)
  return { min, minHour: prices.indexOf(min), max, maxHour: prices.indexOf(max), average, lower, upper, ticks }
}
