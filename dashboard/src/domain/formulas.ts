import type {
  EnergySnapshot,
  DailyRecord,
  DailyRecordValue,
  DailyRecords,
  DailyRecordsOptions,
  GreenTariffReconciliationValue,
  GreenTariffReport,
  GreenTariffReceiptReconciliation,
  GridHistoryDay,
  GridHistorySpan,
  MonthTariffScenario,
  MonthRow,
  PlantSpending,
  ProductionProjection,
  ProductionProjectionPeriod,
  Tariff,
} from './types'
import { rowRoiMoney, type Currency } from './money'
import { calendarPeriods, elapsedKyivPeriodMs, kyivDayBounds, type DateBounds } from './date-range'

export const PERCENT_DIVISOR = 100
export const HOUR_MS = 3_600_000
export const ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER = 4.32 / 2.64

export function comparisonMetricDelta(value: number | undefined, reference: number | undefined) {
  if (value === undefined || reference === undefined || !Number.isFinite(value) || !Number.isFinite(reference)) {
    return undefined
  }
  const change = value - reference
  return {
    change,
    percent: reference !== 0 ? change / Math.abs(reference) * PERCENT_DIVISOR : change === 0 ? 0 : undefined,
  }
}

export interface GridTotals {
  readonly onMs: number
  readonly offMs: number
  readonly outageCount: number
}

export interface GridPeriod {
  readonly key: string
  readonly totals?: GridTotals
}

function addGridTotals(a: GridTotals, b: GridTotals): GridTotals {
  return { onMs: a.onMs + b.onMs, offMs: a.offMs + b.offMs, outageCount: a.outageCount + b.outageCount }
}

export function gridPeriodTotals(days: readonly GridHistoryDay[], keys: readonly string[], monthly: boolean) {
  const byPeriod = new Map<string, GridTotals>()
  const empty: GridTotals = { onMs: 0, offMs: 0, outageCount: 0 }
  let total: GridTotals | undefined
  for (const day of days) {
    const key = monthly ? day.date.slice(0, 7) : day.date
    if (!keys.length || key < keys[0] || key > keys[keys.length - 1]) continue
    let onMs = 0
    let offMs = 0
    let outageCount = 0
    for (const span of day.spans) {
      const duration = gridTime(span.until) - gridTime(span.from)
      if (span.state === 'on') onMs += duration
      if (span.state === 'off') {
        offMs += duration
        if (span.confirmedStart) outageCount++
      }
    }
    if (onMs === 0 && offMs === 0) continue
    const value = { onMs, offMs, outageCount }
    byPeriod.set(key, addGridTotals(byPeriod.get(key) ?? empty, value))
    total = addGridTotals(total ?? empty, value)
  }
  const periods: readonly GridPeriod[] = keys.map((key) => ({ key, totals: byPeriod.get(key) }))
  return { periods, total }
}

/** Off-grid hours by `YYYY-MM-DD` day of a month, or by `YYYY-MM` month of a year. Untracked periods are left out. */
export function gridOffHours(days: readonly GridHistoryDay[], period: string, mode: 'monthly' | 'daily'): ReadonlyMap<string, number> {
  const own = days.filter(({ date }) => date.startsWith(period))
  const keys = calendarPeriods([own[0]?.date ?? '', own.at(-1)?.date ?? ''], mode)
  return new Map(gridPeriodTotals(own, keys, mode === 'monthly').periods.flatMap(({ key, totals }) =>
    totals ? [[key, totals.offMs / HOUR_MS] as const] : []))
}

export function gridTimeShares(totals: GridTotals | undefined, bounds: DateBounds, period: 'monthly' | 'daily', asOf: number) {
  if (!totals) return undefined
  const elapsed = elapsedKyivPeriodMs(bounds, period, asOf)
  if (!(elapsed > 0)) return undefined

  return {
    on: totals.onMs / elapsed * PERCENT_DIVISOR,
    off: totals.offMs / elapsed * PERCENT_DIVISOR,
  }
}

interface ObservedGridSpan {
  readonly state: GridHistorySpan['state']
  readonly from: number
  readonly until: number
  readonly firstDate: string
  readonly lastDate: string
  readonly confirmedStart?: true
}

export interface GridOutage {
  readonly from: number
  readonly until: number
  readonly firstDate: string
  readonly lastDate: string
  readonly observedMs: number
  readonly confirmedStart: boolean
  readonly end: 'confirmed' | 'unknown' | 'ongoing'
  readonly partial: boolean
}

function gridTime(value: string) {
  // Date.parse retains milliseconds; keep Recorder's remaining precision for durations and joins.
  return Date.parse(value) + Number(`0.${value.match(/\.\d{3}(\d+)/)?.[1] ?? '0'}`)
}

export function gridOutages(days: readonly GridHistoryDay[]): readonly GridOutage[] {
  const spans: ObservedGridSpan[] = []
  for (const day of days) {
    for (const span of day.spans) {
      const from = gridTime(span.from)
      const until = gridTime(span.until)
      const last = spans.at(-1)
      if (last?.until === from && last.state === span.state && !span.confirmedStart) {
        spans[spans.length - 1] = { ...last, until, lastDate: day.date }
      } else {
        spans.push({ ...span, from, until, firstDate: day.date, lastDate: day.date })
      }
    }
  }

  const outages: GridOutage[] = []
  const lastObserved = days.at(-1)?.observedUntil
  for (let index = 0; index < spans.length; index++) {
    const start = spans[index]
    if (start.state !== 'off') continue
    let last = start
    let observedMs = start.until - start.from
    // Merge only explicit, short unavailable windows bounded by off on both sides.
    while (true) {
      const gap = spans[index + 1]
      const next = spans[index + 2]
      if (gap?.state !== 'unavailable' || next?.state !== 'off' || next.confirmedStart
        || gap.from !== last.until || gap.until !== next.from || gap.until - gap.from > 600_000) break
      observedMs += next.until - next.from
      last = next
      index += 2
    }
    const next = spans[index + 1]
    const end = next?.state === 'on' && next.from === last.until ? 'confirmed'
      : !next && lastObserved && last.until === gridTime(lastObserved) ? 'ongoing' : 'unknown'
    outages.push({
      from: start.from, until: last.until, firstDate: start.firstDate, lastDate: last.lastDate,
      observedMs, confirmedStart: start.confirmedStart === true, end,
      partial: start !== last || !start.confirmedStart || end === 'unknown',
    })
  }
  return outages
}

interface GridTimeRange {
  readonly from: number
  readonly until: number
}

export interface GridDayOutage extends GridTimeRange {
  readonly spans: readonly GridTimeRange[]
  readonly observedMs: number
  readonly confirmedStart: boolean
  readonly end: GridOutage['end']
  readonly partial: boolean
}

export interface GridOutageDay extends GridTimeRange {
  readonly date: string
  readonly on: readonly GridTimeRange[]
  readonly outages: readonly GridDayOutage[]
}

/** Days with off-grid time in a `YYYY-MM` or `YYYY-MM-DD` period. Outages are cut at Kyiv midnight. */
export function gridOutageDays(days: readonly GridHistoryDay[], period: string): readonly GridOutageDay[] {
  const outages = gridOutages(days)
  const result: GridOutageDay[] = []
  for (const { date, spans } of days) {
    if (!date.startsWith(period)) continue
    const ranges = (state: GridHistorySpan['state']) => spans.filter((span) => span.state === state)
      .map((span): GridTimeRange => ({ from: gridTime(span.from), until: gridTime(span.until) }))
    const off = ranges('off')
    if (!off.length) continue

    const [dayFrom, dayUntil] = kyivDayBounds(date)
    result.push({
      date, from: dayFrom, until: dayUntil, on: ranges('on'),
      outages: outages.filter((outage) => outage.firstDate <= date && outage.lastDate >= date).map((outage) => {
        const from = Math.max(outage.from, dayFrom)
        const until = Math.min(outage.until, dayUntil)
        const own = off.filter((span) => span.from >= outage.from && span.until <= outage.until)
        const observedMs = own.reduce((sum, span) => sum + span.until - span.from, 0)
        const confirmedStart = outage.confirmedStart || outage.firstDate < date
        const end = outage.lastDate > date ? 'confirmed' : outage.end
        return {
          from, until, spans: own, observedMs, confirmedStart, end,
          // Summing recorded spans can lose a fraction of a millisecond.
          partial: !confirmedStart || end === 'unknown' || until - from - observedMs > 1,
        }
      }),
    })
  }
  return result
}

export function gridOutageRecords(days: readonly GridHistoryDay[], [from, to]: DateBounds, limit = 10) {
  const outages = from && to ? gridOutages(days).filter((outage) =>
    outage.end === 'confirmed' && !outage.partial && outage.firstDate <= to && outage.lastDate >= from
  ) : []
  return {
    count: outages.length,
    longest: [...outages].sort((a, b) => b.observedMs - a.observedMs || b.from - a.from).slice(0, limit),
    shortest: outages.sort((a, b) => a.observedMs - b.observedMs || b.from - a.from).slice(0, limit),
  }
}

export interface TotalInvestmentMoneyInput {
  readonly spendings: readonly PlantSpending[]
  readonly currency: Currency
  readonly spendingUsdRate: (spending: PlantSpending) => number
  readonly throughMonth?: Date
}

export interface MonthlyUsdRate {
  readonly date: Date
  readonly usdRate: number
}

function monthIndex(date: Date) {
  return date.getFullYear() * 12 + date.getMonth()
}

export function monthlyPaceEstimate(value: number, month: Date, asOf: Date) {
  if (
    !Number.isFinite(value)
    || month.getFullYear() !== asOf.getFullYear()
    || month.getMonth() !== asOf.getMonth()
  ) return undefined

  const monthDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const dayFraction = (
    asOf.getHours()
    + asOf.getMinutes() / 60
    + asOf.getSeconds() / 3_600
    + asOf.getMilliseconds() / 3_600_000
  ) / 24
  const elapsedDays = Math.min(monthDays, Math.max(1, asOf.getDate() - 1 + dayFraction))

  return (value / elapsedDays) * monthDays
}

export interface EnergyByZone {
  readonly day: number
  readonly night: number
  readonly total: number
}

export function monthlyPaceEstimateByZone(
  energy: EnergyByZone,
  month: Date,
  asOf: Date,
): EnergyByZone | undefined {
  const total = monthlyPaceEstimate(energy.total, month, asOf)
  if (total === undefined) return undefined

  const day = monthlyPaceEstimate(energy.day, month, asOf)
  const night = monthlyPaceEstimate(energy.night, month, asOf)
  if (day === undefined || night === undefined) return undefined

  return { day, night, total }
}

function spendingApplies(spending: PlantSpending, throughMonth?: Date) {
  return !throughMonth || monthIndex(spending.date) <= monthIndex(throughMonth)
}

export function totalInvestmentUsd(
  spendings: readonly PlantSpending[],
  throughMonth?: Date,
) {
  return spendings.reduce(
    (sum, spending) => sum + (spendingApplies(spending, throughMonth) ? spending.amountUsd : 0),
    0,
  )
}

export function totalInvestmentMoney({
  spendings,
  currency,
  spendingUsdRate,
  throughMonth,
}: TotalInvestmentMoneyInput) {
  if (currency === 'USD') return totalInvestmentUsd(spendings, throughMonth)

  return spendings.reduce(
    (sum, spending) => sum + (
      spendingApplies(spending, throughMonth)
        ? spending.amountUsd * spendingUsdRate(spending)
        : 0
    ),
    0,
  )
}

export function investmentUsdRateForDate(
  date: Date,
  rows: readonly MonthlyUsdRate[],
  fallbackUsdRate = 1,
) {
  const matchingRate = rows.find((row) => monthIndex(row.date) === monthIndex(date))?.usdRate
  if (matchingRate && matchingRate > 0) return matchingRate

  let latestMonth = Number.NEGATIVE_INFINITY
  let latestRate: number | undefined
  rows.forEach((row) => {
    const rowMonth = monthIndex(row.date)
    if (row.usdRate > 0 && rowMonth >= latestMonth) {
      latestMonth = rowMonth
      latestRate = row.usdRate
    }
  })

  if (latestRate) return latestRate

  return fallbackUsdRate > 0 ? fallbackUsdRate : 1
}

export function spendingUsdInMonth(spendings: readonly PlantSpending[], month: Date) {
  return spendings.reduce(
    (sum, spending) => sum + (monthIndex(spending.date) === monthIndex(month) ? spending.amountUsd : 0),
    0,
  )
}

export function consumedTotal(row: EnergySnapshot) {
  return row.consumedDay + row.consumedNight
}

export function importTotal(row: EnergySnapshot) {
  return row.importDay + row.importNight
}

export function solarCoveragePercent(consumed: number, imported: number) {
  if (consumed <= 0) return 0
  return ((consumed - imported) / consumed) * PERCENT_DIVISOR
}

export function dailyRecords(source: readonly MonthRow[], options: DailyRecordsOptions): DailyRecords {
  const today = startOfLocalDay(options.today).getTime()
  const launch = options.launchDate ? startOfLocalDay(options.launchDate).getTime() : -Infinity
  const first = options.from ? startOfLocalDay(options.from).getTime() : -Infinity
  const last = options.to ? startOfLocalDay(options.to).getTime() : Infinity
  const from = Math.min(first, last)
  const to = Math.max(first, last)
  const rows = source.filter((row) => {
    const day = startOfLocalDay(row.date).getTime()
    return day < today && day > launch && day >= from && day <= to
  }).sort((a, b) => a.date.getTime() - b.date.getTime())

  function record(
    metric: DailyRecord['metric'],
    unit: DailyRecord['unit'],
    valueFor: (row: MonthRow) => number | undefined,
  ): DailyRecord {
    const values: DailyRecordValue[] = []
    for (const row of rows) {
      const value = valueFor(row)
      if (value === undefined || !Number.isFinite(value)) continue
      values.push({ date: row.date, value })
    }
    const limit = options.limit !== undefined && Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10
    const latestFirst = (a: typeof values[number], b: typeof values[number]) => b.date.getTime() - a.date.getTime()
    const lowestDays = [...values].sort((a, b) => a.value - b.value || latestFirst(a, b)).slice(0, limit)
    const highestDays = [...values].sort((a, b) => b.value - a.value || latestFirst(a, b)).slice(0, limit)
    return { metric, unit, lowest: lowestDays[0], highest: highestDays[0], lowestDays, highestDays }
  }

  return {
    rows,
    metrics: [
      record('production', 'energy', (row) => row.production),
      record('consumption', 'energy', (row) => row.consumedTotal),
      record('import', 'energy', (row) => row.importTotal),
      record('export', 'energy', exportTotal),
      record('losses', 'energy', (row) => row.lossesDay === undefined || row.lossesNight === undefined
        ? undefined : row.lossesDay + row.lossesNight),
      record('solarCoverage', 'percent', (row) => row.consumedTotal > 0
        ? solarCoveragePercent(row.consumedTotal, row.importTotal) : undefined),
      record('roi', 'money', (row) => options.currency === 'USD' && !(row.usdRate > 0) && !row.roiUsd
        ? undefined : rowRoiMoney(row, options.currency)),
    ],
  }
}

export function exportTotal(row: EnergySnapshot) {
  return row.exportDay + row.exportNight
}

export function productionProjectionPeriodAt(
  date: Date,
  projection?: ProductionProjection | null,
): ProductionProjectionPeriod | undefined {
  const periods = projection?.periods
  if (!periods?.length) return undefined

  let active: ProductionProjectionPeriod | undefined
  for (const period of periods) {
    if (startOfLocalDay(period.effectiveDate) > startOfLocalDay(date)) break
    active = period
  }

  return active
}

export function expectedProductionForDay(
  date: Date,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  if (!projection || (launchDate && startOfLocalDay(date) < startOfLocalDay(launchDate))) return undefined
  const period = productionProjectionPeriodAt(date, projection)
  const value = (period ?? projection).dailyKwh[date.getMonth()]
  return finiteProjectionValue(value)
}

export function expectedProductionForMonth(
  date: Date,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  if (!projection) return undefined
  const start = new Date(date.getFullYear(), date.getMonth(), 1)
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0)
  const activeStart = launchDate && startOfLocalDay(launchDate) > start
    ? startOfLocalDay(launchDate)
    : start
  if (activeStart > end) return undefined

  const periods = projection.periods
  const monthlyValue = finiteProjectionValue(projection.monthlyKwh[date.getMonth()])
  if (!periods?.length) {
    if (monthlyValue === undefined) return undefined
    return monthlyValue * (inclusiveDaysBetween(activeStart, end) / end.getDate())
  }

  let total = 0
  let hasValue = false
  for (let day = activeStart.getDate(); day <= end.getDate(); day += 1) {
    const current = new Date(date.getFullYear(), date.getMonth(), day)
    const period = productionProjectionPeriodAt(current, projection)
    const value = finiteProjectionValue(period?.monthlyKwh[date.getMonth()])
    if (value === undefined) continue
    total += value / end.getDate()
    hasValue = true
  }

  return hasValue ? total : undefined
}

export function expectedProductionForRow(
  row: Pick<MonthRow, 'date' | 'month'>,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  return /^\d{4}-\d{2}-\d{2}$/.test(row.month)
    ? expectedProductionForDay(row.date, projection, launchDate)
    : expectedProductionForMonth(row.date, projection, launchDate)
}

export function normalizedProductionPerformance(
  rows: readonly Pick<MonthRow, 'date' | 'month' | 'production'>[],
  projection?: ProductionProjection | null,
  launchDate?: Date,
  today = new Date(),
) {
  const currentMonth = new Date(today.getFullYear(), today.getMonth(), 1)
  let actual = 0
  let expected = 0

  for (const row of rows) {
    if (row.date >= currentMonth) continue
    const rowExpected = expectedProductionForMonth(row.date, projection, launchDate)
    if (rowExpected === undefined || rowExpected <= 0 || !Number.isFinite(row.production)) continue
    actual += row.production
    expected += rowExpected
  }

  if (expected <= 0) return undefined
  return actual / expected
}

export function projectionCapacityForDate(
  date: Date,
  projection?: ProductionProjection | null,
) {
  return productionProjectionPeriodAt(date, projection)?.capacityKwp
}

export function projectionModulesForDate(
  date: Date,
  projection?: ProductionProjection | null,
) {
  return productionProjectionPeriodAt(date, projection)?.modules
}

export interface ProjectionCapacityRange {
  readonly startKwp: number
  readonly endKwp: number
}

export function projectionCapacityRangeForRow(
  row: Pick<MonthRow, 'date' | 'month'>,
  projection?: ProductionProjection | null,
  launchDate?: Date,
  fallbackCapacityKwp?: number,
): ProjectionCapacityRange | undefined {
  const daily = /^\d{4}-\d{2}-\d{2}$/.test(row.month)
  const end = daily ? row.date : new Date(row.date.getFullYear(), row.date.getMonth() + 1, 0)
  const start = launchDate && launchDate > row.date && launchDate <= end ? launchDate : row.date
  const startKwp = projectionCapacityForDate(start, projection) ?? fallbackCapacityKwp
  const endKwp = projectionCapacityForDate(end, projection) ?? fallbackCapacityKwp
  if (startKwp === undefined || endKwp === undefined) return undefined

  return { startKwp, endKwp }
}

export interface ProductionProjectionTransition {
  readonly effectiveDate: Date
  readonly fromModules: number
  readonly toModules: number
  readonly fromCapacityKwp: number
  readonly toCapacityKwp: number
}

export function productionProjectionTransitionsForSpending(
  projection: ProductionProjection | null | undefined,
  spendingId: number,
): readonly ProductionProjectionTransition[] {
  const periods = projection?.periods ?? []

  return periods.flatMap((current, index) => {
    const previous = periods[index - 1]
    if (current.spendingId !== spendingId || !previous) return []

    return [{
      effectiveDate: current.effectiveDate,
      fromModules: previous.modules,
      toModules: current.modules,
      fromCapacityKwp: previous.capacityKwp,
      toCapacityKwp: current.capacityKwp,
    }]
  })
}

export function dateWeightedProjectionCapacity(
  rows: readonly Pick<MonthRow, 'date' | 'month'>[],
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  let weightedCapacity = 0
  let activeDays = 0

  for (const row of rows) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.month)) {
      if (launchDate && startOfLocalDay(row.date) < startOfLocalDay(launchDate)) continue
      const capacity = projectionCapacityForDate(row.date, projection)
      if (capacity === undefined) continue
      weightedCapacity += capacity
      activeDays += 1
      continue
    }

    const end = new Date(row.date.getFullYear(), row.date.getMonth() + 1, 0)
    const start = launchDate && startOfLocalDay(launchDate) > row.date
      ? startOfLocalDay(launchDate)
      : new Date(row.date.getFullYear(), row.date.getMonth(), 1)
    if (start > end) continue
    for (let day = start.getDate(); day <= end.getDate(); day += 1) {
      const current = new Date(row.date.getFullYear(), row.date.getMonth(), day)
      const capacity = projectionCapacityForDate(current, projection)
      if (capacity === undefined) continue
      weightedCapacity += capacity
      activeDays += 1
    }
  }

  return activeDays ? weightedCapacity / activeDays : undefined
}

function finiteProjectionValue(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function startOfLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function inclusiveDaysBetween(start: Date, end: Date) {
  return Math.round((startOfLocalDay(end).getTime() - startOfLocalDay(start).getTime()) / 86_400_000) + 1
}

export function productionYieldKwhPerKwp(production: number, capacityKwp?: number) {
  if (!capacityKwp || capacityKwp <= 0) return undefined
  return production / capacityKwp
}

export function capacityDeltaPct(firstCapacityKwp?: number, secondCapacityKwp?: number) {
  if (!firstCapacityKwp || !secondCapacityKwp || secondCapacityKwp <= 0) return undefined
  return ((firstCapacityKwp - secondCapacityKwp) / secondCapacityKwp) * 100
}

export function capacityAdjustedProductionSurplus(
  firstProduction: number,
  secondProduction: number,
  firstCapacityKwp?: number,
  secondCapacityKwp?: number,
) {
  if (!firstCapacityKwp || !secondCapacityKwp || secondCapacityKwp <= 0) return undefined

  const expectedFirstProduction = secondProduction * (firstCapacityKwp / secondCapacityKwp)
  return firstProduction - expectedFirstProduction
}

export function balance(row: EnergySnapshot) {
  return importTotal(row) - exportTotal(row)
}

export function commercialBalance(row: EnergySnapshot, isCommercial: boolean) {
  return importTotal(row) - (isCommercial ? exportTotal(row) : 0)
}

export function exportTaxRate(tariff: Tariff) {
  return tariff.exportTaxes.reduce((sum, [, value]) => sum + value / PERCENT_DIVISOR, 0)
}

export function netExportPrice(tariff: Tariff) {
  return tariff.export * (1 - exportTaxRate(tariff))
}

export function netExportNightPrice(tariff: Tariff) {
  return tariff.exportNight * (1 - exportTaxRate(tariff))
}

export function exportPayout(row: EnergySnapshot, tariff: Tariff) {
  const surplus = Math.max(0, -commercialBalance(row, true))
  const totalExport = exportTotal(row)
  if (surplus <= 0 || totalExport <= 0) return 0

  const paidDay = surplus * (row.exportDay / totalExport)
  const paidNight = surplus - paidDay
  return paidDay * netExportPrice(tariff) + paidNight * netExportNightPrice(tariff)
}

export function grossExportPayout(row: EnergySnapshot, tariff: Tariff) {
  const surplus = Math.max(0, -commercialBalance(row, true))
  const totalExport = exportTotal(row)
  if (surplus <= 0 || totalExport <= 0) return 0

  const paidDay = surplus * (row.exportDay / totalExport)
  const paidNight = surplus - paidDay
  return paidDay * tariff.export + paidNight * tariff.exportNight
}

export function reconciliationValue(receipt: number, solaroid: number): GreenTariffReconciliationValue {
  const delta = receipt - solaroid
  const deltaPercent = solaroid === 0
    ? delta === 0 ? 0 : undefined
    : Math.abs(delta / solaroid) * PERCENT_DIVISOR

  return { receipt, solaroid, delta, deltaPercent }
}

export function greenTariffReceiptReconciliation(
  row: MonthRow,
  report: GreenTariffReport,
): GreenTariffReceiptReconciliation {
  const tariff: Tariff = {
    importDay: row.importPriceDay,
    importNight: row.importPriceNight,
    electricHeatingThresholdKwh: row.electricHeatingThresholdKwh,
    export: row.exportPriceDay,
    exportNight: row.exportPriceNight,
    exportTaxes: [
      ['vat', row.exportPersonalIncomeTax],
      ['mil', row.exportMilitary],
    ],
  }
  const solaroidGrossUah = grossExportPayout(row, tariff)
  const personalIncomeRate = percentageRate(row.exportPersonalIncomeTax)
  const militaryLevyRate = percentageRate(row.exportMilitary)
  const solaroidPersonalIncomeUah = solaroidGrossUah * personalIncomeRate
  const solaroidMilitaryLevyUah = solaroidGrossUah * militaryLevyRate
  const solaroidNetUah = solaroidGrossUah - solaroidPersonalIncomeUah - solaroidMilitaryLevyUah
  const solaroidConsumerKwh = Math.max(row.balance, 0)
  const solaroidSupplierKwh = Math.max(-row.balance, 0)
  const purchaseKwh = report.purchase.greenTariff.kwh + report.purchase.weightedPrice.kwh
  const greenTariffCalculatedUah = purchaseAmount(report.purchase.greenTariff.kwh, report.purchase.greenTariff.priceKopPerKwh)
  const weightedPriceCalculatedUah = purchaseAmount(report.purchase.weightedPrice.kwh, report.purchase.weightedPrice.priceKopPerKwh)
  const purchaseAmountUah = report.purchase.greenTariff.amountUah + report.purchase.weightedPrice.amountUah
  const withheldUah = report.payment.taxes.personalIncomeUah + report.payment.taxes.militaryLevyUah
  const calculatedNetUah = report.payment.grossUah - withheldUah
  const supplierPayableKwh = report.energy.payable.supplierKwh

  return {
    summary: {
      netUah: report.payment.netUah,
      supplierPayableKwh,
      withheldUah,
      effectiveGrossUahPerKwh: ratio(report.payment.grossUah, supplierPayableKwh),
      effectiveNetUahPerKwh: ratio(report.payment.netUah, supplierPayableKwh),
      withheldTaxPercent: ratio(withheldUah * PERCENT_DIVISOR, report.payment.grossUah),
    },
    energySource: row.utilityMeter ? 'utility-meter' : 'home-assistant',
    grid: {
      importKwh: reconciliationValue(report.energy.grid.importKwh, row.importTotal),
      exportKwh: reconciliationValue(report.energy.grid.exportKwh, exportTotal(row)),
    },
    payable: {
      consumerKwh: reconciliationValue(report.energy.payable.consumerKwh, solaroidConsumerKwh),
      supplierKwh: reconciliationValue(supplierPayableKwh, solaroidSupplierKwh),
    },
    settlement: {
      grossUah: reconciliationValue(report.payment.grossUah, solaroidGrossUah),
      netUah: reconciliationValue(report.payment.netUah, solaroidNetUah),
    },
    taxes: {
      personalIncomeUah: reconciliationValue(report.payment.taxes.personalIncomeUah, solaroidPersonalIncomeUah),
      militaryLevyUah: reconciliationValue(report.payment.taxes.militaryLevyUah, solaroidMilitaryLevyUah),
    },
    arithmetic: {
      supplierPayableKwh: reconciliationValue(supplierPayableKwh, purchaseKwh),
      greenTariffAmountUah: reconciliationValue(report.purchase.greenTariff.amountUah, greenTariffCalculatedUah),
      weightedPriceAmountUah: reconciliationValue(report.purchase.weightedPrice.amountUah, weightedPriceCalculatedUah),
      grossUah: reconciliationValue(report.payment.grossUah, purchaseAmountUah),
      netUah: reconciliationValue(report.payment.netUah, calculatedNetUah),
    },
  }
}

function percentageRate(value: number) {
  return value > 1 ? value / PERCENT_DIVISOR : value
}

function purchaseAmount(kwh: number, priceKopPerKwh: number) {
  return kwh * priceKopPerKwh / PERCENT_DIVISOR
}

function ratio(value: number, base: number) {
  return base === 0 ? undefined : value / base
}

function hasElectricHeatingTier(tariff: Tariff) {
  return Boolean(
    tariff.electricHeatingThresholdKwh &&
    tariff.electricHeatingThresholdKwh > 0,
  )
}

export function electricHeatingSeasonThreshold(date: Date, threshold?: number) {
  if (!threshold || threshold <= 0) return undefined
  return date.getMonth() >= 9 || date.getMonth() <= 3 ? threshold : undefined
}

export function projectedMonthTariff(tariff: Tariff, date: Date, heatingThreshold?: number): Tariff {
  const electricHeatingThresholdKwh = electricHeatingSeasonThreshold(
    date,
    heatingThreshold ?? tariff.electricHeatingThresholdKwh,
  )
  const divisor = electricHeatingThresholdKwh ? ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : 1

  return {
    ...tariff,
    importDay: regularImportDayPrice(tariff) / divisor,
    importNight: regularImportNightPrice(tariff) / divisor,
    electricHeatingThresholdKwh,
  }
}

export function regularImportDayPrice(tariff: Tariff) {
  return hasElectricHeatingTier(tariff) ? tariff.importDay * ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : tariff.importDay
}

export function regularImportNightPrice(tariff: Tariff) {
  return hasElectricHeatingTier(tariff) ? tariff.importNight * ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : tariff.importNight
}

export interface ImportCostBreakdown {
  readonly discountedDay: number
  readonly discountedNight: number
  readonly regularDay: number
  readonly regularNight: number
  readonly discountedCost: number
  readonly regularCost: number
  readonly total: number
}

export function importCostBreakdown(importDay: number, importNight: number, tariff: Tariff): ImportCostBreakdown {
  const currentImportTotal = importDay + importNight
  if (currentImportTotal <= 0) {
    return {
      discountedDay: 0,
      discountedNight: 0,
      regularDay: 0,
      regularNight: 0,
      discountedCost: 0,
      regularCost: 0,
      total: 0,
    }
  }

  if (!hasElectricHeatingTier(tariff)) {
    const regularCost = importDay * tariff.importDay + importNight * tariff.importNight
    return {
      discountedDay: 0,
      discountedNight: 0,
      regularDay: importDay,
      regularNight: importNight,
      discountedCost: 0,
      regularCost,
      total: regularCost,
    }
  }

  const threshold = tariff.electricHeatingThresholdKwh ?? 0
  const regularTotal = Math.max(0, currentImportTotal - threshold)
  const dayShare = importDay / currentImportTotal
  const regularDay = regularTotal * dayShare
  const regularNight = regularTotal - regularDay
  const discountedDay = importDay - regularDay
  const discountedNight = importNight - regularNight
  const discountedCost =
    discountedDay * tariff.importDay +
    discountedNight * tariff.importNight
  const regularCost = regularDay * regularImportDayPrice(tariff) + regularNight * regularImportNightPrice(tariff)

  return {
    discountedDay,
    discountedNight,
    regularDay,
    regularNight,
    discountedCost,
    regularCost,
    total: discountedCost + regularCost,
  }
}

export function importEnergyCost(importDay: number, importNight: number, tariff: Tariff) {
  return importCostBreakdown(importDay, importNight, tariff).total
}

export interface ConsumptionWithoutPlantProjection {
  readonly consumedDay: number
  readonly consumedNight: number
  readonly consumedTotal: number
  readonly lossesDay: number
  readonly lossesNight: number
  readonly lossesTotal: number
  readonly projectedDay: number
  readonly projectedNight: number
  readonly projectedTotal: number
  readonly dayCost: number
  readonly nightCost: number
  readonly totalCost: number
}

export function projectConsumptionWithoutPlant(
  consumedDay: number,
  consumedNight: number,
  inverterLosses: number,
  tariff: Tariff,
): ConsumptionWithoutPlantProjection {
  const safeConsumedDay = Math.max(0, consumedDay)
  const safeConsumedNight = Math.max(0, consumedNight)
  const consumedTotal = safeConsumedDay + safeConsumedNight
  const lossesTotal = Math.min(Math.max(0, inverterLosses), consumedTotal)
  const dayShare = consumedTotal > 0 ? safeConsumedDay / consumedTotal : 0
  const lossesDay = lossesTotal * dayShare
  const lossesNight = lossesTotal - lossesDay
  const projectedDay = safeConsumedDay - lossesDay
  const projectedNight = safeConsumedNight - lossesNight
  const projectedTotal = projectedDay + projectedNight
  const cost = importCostBreakdown(projectedDay, projectedNight, tariff)
  const dayCost = cost.discountedDay * tariff.importDay + cost.regularDay * regularImportDayPrice(tariff)
  const nightCost = cost.discountedNight * tariff.importNight + cost.regularNight * regularImportNightPrice(tariff)

  return {
    consumedDay: safeConsumedDay,
    consumedNight: safeConsumedNight,
    consumedTotal,
    lossesDay,
    lossesNight,
    lossesTotal,
    projectedDay,
    projectedNight,
    projectedTotal,
    dayCost,
    nightCost,
    totalCost: dayCost + nightCost,
  }
}

export function consumedPrice(row: EnergySnapshot, tariff: Tariff) {
  return importEnergyCost(row.consumedDay, row.consumedNight, tariff)
}

export function weightedImportPrice(row: EnergySnapshot, tariff: Tariff) {
  const currentImportTotal = importTotal(row)
  if (currentImportTotal <= 0) return tariff.importDay || tariff.importNight

  return importEnergyCost(row.importDay, row.importNight, tariff) / currentImportTotal
}

export function selfConsumed(row: EnergySnapshot) {
  return Math.max(0, row.production - exportTotal(row))
}

export interface ProjectedSolarSelfConsumption {
  readonly dayKwh: number
  readonly nightKwh: number
  readonly totalKwh: number
  readonly source: 'history' | 'upper-bound'
}

export function projectSolarSelfConsumption(
  productionKwh: number,
  consumedDay: number,
  consumedNight: number,
  history: readonly EnergySnapshot[],
): ProjectedSolarSelfConsumption {
  let production = 0
  let solarDay = 0
  let solarNight = 0

  for (const row of history) {
    if (row.production <= 0) continue
    const day = Math.max(0, row.consumedDay - row.importDay)
    const night = Math.max(0, row.consumedNight - row.importNight)
    const measured = day + night
    const onsite = Math.min(row.production, selfConsumed(row), consumedTotal(row), measured)
    const scale = measured > 0 ? onsite / measured : 0
    production += row.production
    solarDay += day * scale
    solarNight += night * scale
  }

  const consumed = Math.max(0, consumedDay) + Math.max(0, consumedNight)
  const measured = solarDay + solarNight
  const share = production > 0 ? measured / production : 1
  const dayShare = measured > 0 ? solarDay / measured : consumed > 0 ? consumedDay / consumed : 0
  const available = Math.max(0, productionKwh) * share
  const dayKwh = Math.min(Math.max(0, consumedDay), available * dayShare)
  const nightKwh = Math.min(Math.max(0, consumedNight), available * (1 - dayShare))

  return { dayKwh, nightKwh, totalKwh: dayKwh + nightKwh, source: production > 0 ? 'history' : 'upper-bound' }
}

export function avoidedImportCost(
  consumedDay: number,
  consumedNight: number,
  solar: ProjectedSolarSelfConsumption,
  tariff: Tariff,
) {
  return importEnergyCost(consumedDay, consumedNight, tariff)
    - importEnergyCost(Math.max(0, consumedDay - solar.dayKwh), Math.max(0, consumedNight - solar.nightKwh), tariff)
}

export function selfConsumptionSavings(row: EnergySnapshot, tariff: Tariff) {
  const measuredSelfConsumedDay = Math.max(0, row.consumedDay - row.importDay)
  const measuredSelfConsumedNight = Math.max(0, row.consumedNight - row.importNight)

  if (measuredSelfConsumedDay > 0 || measuredSelfConsumedNight > 0) {
    return consumedPrice(row, tariff) - importEnergyCost(row.importDay, row.importNight, tariff)
  }

  return selfConsumed(row) * weightedImportPrice(row, tariff)
}

export function payment(row: EnergySnapshot, tariff: Tariff, isCommercial = true) {
  const currentBalance = commercialBalance(row, isCommercial)

  if (currentBalance < 0) {
    return exportPayout(row, tariff)
  }

  const currentImportTotal = importTotal(row)
  if (currentImportTotal <= 0) return 0

  const paidExport = isCommercial ? exportTotal(row) : 0
  const coveredImportDay = paidExport * (row.importDay / currentImportTotal)
  const coveredImportNight = paidExport * (row.importNight / currentImportTotal)
  const remainingImportDay = row.importDay - coveredImportDay
  const remainingImportNight = row.importNight - coveredImportNight

  return -(
    importEnergyCost(remainingImportDay, remainingImportNight, tariff)
  )
}

export function savings(row: EnergySnapshot, tariff: Tariff, isCommercial = true) {
  if (!isCommercial) return selfConsumptionSavings(row, tariff)

  return consumedPrice(row, tariff) + payment(row, tariff, isCommercial)
}

export function tariffFromMonthRow(row: MonthRow): Tariff {
  return {
    importDay: row.importPriceDay,
    importNight: row.importPriceNight,
    electricHeatingThresholdKwh: row.electricHeatingThresholdKwh,
    export: row.exportPriceDay,
    exportNight: row.exportPriceNight,
    exportTaxes: [
      ['vat', row.exportPersonalIncomeTax],
      ['mil', row.exportMilitary],
    ],
  }
}

export function repriceMonthRow(
  row: MonthRow,
  scenario: MonthTariffScenario,
  transitionDailyRows: readonly MonthRow[] = [],
): MonthRow {
  const baseTariff = tariffFromMonthRow(row)
  const baseNetExportDay = netExportPrice(baseTariff)
  const exportScale = baseNetExportDay > 0
    ? scenario.netExportDayUahPerKwh / baseNetExportDay
    : 1
  const tariff: Tariff = {
    ...baseTariff,
    importDay: scenario.importDayUahPerKwh,
    importNight: scenario.importNightUahPerKwh,
    export: baseTariff.export * exportScale,
    exportNight: baseTariff.exportNight * exportScale,
  }
  const repriced = repriceFinancials(row, tariff, scenario.usdRate)
  const hasCommercialTransition = transitionDailyRows.some((dailyRow) => dailyRow.isCommercial)
    && transitionDailyRows.some((dailyRow) => !dailyRow.isCommercial)

  if (!hasCommercialTransition) return repriced

  const transitionFinancials = transitionDailyRows.reduce(
    (totals, dailyRow) => {
      const dailyTariff = tariffFromMonthRow(dailyRow)
      const adjustedDailyTariff: Tariff = {
        ...dailyTariff,
        importDay: scenario.importDayUahPerKwh,
        importNight: scenario.importNightUahPerKwh,
        export: dailyTariff.export * exportScale,
        exportNight: dailyTariff.exportNight * exportScale,
      }
      const adjustedDailyRow = repriceFinancials(dailyRow, adjustedDailyTariff)
      return {
        electricityPayment: totals.electricityPayment + adjustedDailyRow.electricityPayment,
        electricitySavings: totals.electricitySavings + adjustedDailyRow.electricitySavings,
      }
    },
    { electricityPayment: 0, electricitySavings: 0 },
  )

  return {
    ...repriced,
    electricityPayment: transitionFinancials.electricityPayment,
    electricitySavings: transitionFinancials.electricitySavings,
    roiUsd: scenario.usdRate ? transitionFinancials.electricitySavings / scenario.usdRate : 0,
  }
}

function repriceFinancials(row: MonthRow, tariff: Tariff, usdRate = row.usdRate): MonthRow {
  const consumedPayment = consumedPrice(row, tariff)
  const electricityPayment = payment(row, tariff, row.isCommercial)
  const electricitySavings = savings(row, tariff, row.isCommercial)

  return {
    ...row,
    exportPrice: tariff.export,
    exportPriceDay: tariff.export,
    exportPriceNight: tariff.exportNight,
    importPriceDay: tariff.importDay,
    importPriceNight: tariff.importNight,
    consumedPayment,
    electricityPayment,
    electricitySavings,
    usdRate,
    roiUsd: usdRate ? electricitySavings / usdRate : 0,
  }
}
