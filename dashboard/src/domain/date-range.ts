export type DateBounds = readonly [first: string, last: string]
export type DailyRangeKey = 'all' | '7d' | '14d' | '21d' | '30d' | 'range'

export function orderedBounds(from: string, to: string): DateBounds {
  return from <= to ? [from, to] : [to, from]
}

export function combinedBounds(energy: DateBounds, grid: DateBounds): DateBounds {
  if (!energy[0]) return grid
  if (!grid[0]) return energy
  return [orderedBounds(energy[0], grid[0])[0], orderedBounds(energy[1], grid[1])[1]]
}

export function shiftDayKey(day: string, count: number) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}

export function latestDailyMonthRange([first, last]: DateBounds): DateBounds {
  if (!last) return ['', '']
  return [orderedBounds(first, `${last.slice(0, 7)}-01`)[1], last]
}

export function resolveDailyRange(
  range: DailyRangeKey, from: string, to: string, bounds: DateBounds,
): DateBounds {
  if (range === 'all' || !bounds[1]) return bounds
  if (range === 'range') return from && to ? orderedBounds(from, to) : latestDailyMonthRange(bounds)
  return [orderedBounds(bounds[0], shiftDayKey(bounds[1], 1 - parseInt(range, 10)))[1], bounds[1]]
}

export function calendarPeriods([from, to]: DateBounds, period: 'monthly' | 'daily') {
  if (!from || !to) return []
  const monthly = period === 'monthly'
  const cursor = new Date(`${monthly ? `${from.slice(0, 7)}-01` : from}T00:00:00Z`)
  const end = monthly ? to.slice(0, 7) : to
  const keys: string[] = []
  for (let key = cursor.toISOString().slice(0, monthly ? 7 : 10); key <= end;) {
    keys.push(key)
    if (monthly) cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    else cursor.setUTCDate(cursor.getUTCDate() + 1)
    key = cursor.toISOString().slice(0, monthly ? 7 : 10)
  }
  return keys
}
