import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { dailyRecords } from './domain/formulas'
import type { DailyRecordMetric, DailyRecordsOptions, GridHistoryDay, MonthRow } from './domain/types'
import { RecordsButton, RecordsModal } from './Records'

function day(date: string, overrides: Partial<MonthRow> = {}): MonthRow {
  return {
    month: date, date: new Date(`${date}T00:00:00`), production: 100,
    consumedDay: 60, consumedNight: 40, consumedTotal: 100,
    importDay: 20, importNight: 10, importTotal: 30,
    exportDay: 10, exportNight: 5, lossesDay: 2, lossesNight: 1,
    balance: 15, exportPrice: 6, exportPriceDay: 6, exportPriceNight: 0,
    exportPersonalIncomeTax: 18, exportMilitary: 5, importPriceDay: 4, importPriceNight: 2,
    consumedPayment: 320, electricityPayment: -60, electricitySavings: 260,
    usdRate: 50, roiUsd: 5.2, isCommercial: true, ...overrides,
  }
}

const options: DailyRecordsOptions = { today: new Date('2026-12-08T15:00:00'), currency: 'UAH' }
const emptyGrid = { gridDays: [], gridBounds: ['', ''] as const }
const gridDays: readonly GridHistoryDay[] = [{
  date: '2026-12-08', observedUntil: '2026-12-08T02:00:00Z', spans: [
    { state: 'on', from: '2026-12-07T22:00:00Z', until: '2026-12-07T22:01:00Z' },
    { state: 'off', from: '2026-12-07T22:01:00Z', until: '2026-12-07T22:01:30Z', confirmedStart: true },
    { state: 'on', from: '2026-12-07T22:01:30Z', until: '2026-12-08T00:00:00Z' },
    { state: 'off', from: '2026-12-08T00:00:00Z', until: '2026-12-08T01:15:00Z', confirmedStart: true },
    { state: 'on', from: '2026-12-08T01:15:00Z', until: '2026-12-08T02:00:00Z' },
  ],
}]
const metric = (rows: readonly MonthRow[], key: DailyRecordMetric, config = options) => dailyRecords(rows, config).metrics.find((record) => record.metric === key)!
const labels = {
  production: 'Production', consumed: 'Consumed', import: 'Import', export: 'Export',
  losses: 'Losses', roi: 'ROI', compare: 'Compare', close: 'Close', value: 'Value',
}

describe('daily records', () => {
  it('sorts copies, keeps zero readings, excludes today, future and partial launch day', () => {
    const rows = [day('2026-12-08', { production: 999 }), day('2026-12-03'), day('2026-12-02', { production: 0 }), day('2026-12-01', { production: 999 }), day('2026-12-09')]
    const result = dailyRecords(rows, { ...options, launchDate: new Date('2026-12-01T12:00:00') })
    expect(result.rows.map((row) => row.month)).toEqual(['2026-12-02', '2026-12-03'])
    expect(result.metrics[0].lowest?.value).toBe(0)
    expect(result.metrics[0].highest?.value).toBe(100)
    expect(rows[0].month).toBe('2026-12-08')
  })

  it('filters inclusive month boundaries without filling missing days', () => {
    const rows = ['2026-10-31', '2026-11-01', '2026-11-30', '2026-12-01'].map((date) => day(date))
    const result = dailyRecords(rows, { ...options, from: new Date('2026-11-01T00:00:00'), to: new Date('2026-11-30T00:00:00') })
    expect(result.rows.map((row) => row.month)).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('supports reversed daily date bounds', () => {
    const rows = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((date) => day(date))
    const result = dailyRecords(rows, { ...options, from: new Date('2026-12-03T14:00:00'), to: new Date('2026-12-02T01:00:00') })
    expect(result.rows.map((row) => row.month)).toEqual(['2026-12-02', '2026-12-03'])
  })

  it('uses latest dates for ties regardless of source order', () => {
    const record = metric([day('2026-12-03'), day('2026-12-01'), day('2026-12-02')], 'production')
    expect(record.lowest?.date).toEqual(new Date('2026-12-03T00:00:00'))
    expect(record.highest).toEqual(record.lowest)
  })

  it('finds independent energy extremes including both export and losses zones', () => {
    const rows = [day('2026-12-01'), day('2026-12-02', {
      production: 200, consumedTotal: 50, importTotal: 60, exportDay: 0, exportNight: 30, lossesDay: 0, lossesNight: 0,
    })]
    expect(metric(rows, 'production').highest?.value).toBe(200)
    expect(metric(rows, 'consumption').lowest?.value).toBe(50)
    expect(metric(rows, 'import').highest?.value).toBe(60)
    expect(metric(rows, 'export').highest?.value).toBe(30)
    expect(metric(rows, 'losses').lowest?.value).toBe(0)
  })

  it('does not invent zero losses when either split is missing', () => {
    const rows = [day('2026-12-01', { lossesDay: undefined }), day('2026-12-02', { lossesNight: undefined }), day('2026-12-03')]
    expect(metric(rows, 'losses').lowest?.value).toBe(3)
    expect(metric(rows, 'losses').lowest?.date).toEqual(rows[2].date)
  })

  it('calculates solar coverage, ignoring zero-consumption days', () => {
    const rows = [day('2026-12-01', { consumedTotal: 0, importTotal: 0 }), day('2026-12-02'), day('2026-12-03', { importTotal: 0 })]
    expect(metric(rows, 'solarCoverage').lowest?.value).toBe(70)
    expect(metric(rows, 'solarCoverage').highest?.value).toBe(100)
  })

  it('ranks ROI in selected currency, not by a shared current rate', () => {
    const rows = [day('2026-12-01', { electricitySavings: 100, usdRate: 20, roiUsd: 5 }), day('2026-12-02', { electricitySavings: 120, usdRate: 40, roiUsd: 3 })]
    expect(metric(rows, 'roi').highest?.date).toEqual(rows[1].date)
    expect(metric(rows, 'roi', { ...options, currency: 'USD' }).highest?.date).toEqual(rows[0].date)
  })

  it('preserves negative and zero ROI; skips invalid USD conversion', () => {
    const rows = [day('2026-12-01', { electricitySavings: -50, roiUsd: -1 }), day('2026-12-02', { electricitySavings: 0, roiUsd: 0 }), day('2026-12-03', { usdRate: 0, roiUsd: 0 })]
    expect(metric(rows, 'roi', { ...options, currency: 'USD' }).lowest?.value).toBe(-1)
    expect(metric(rows, 'roi', { ...options, currency: 'USD' }).highest?.value).toBe(0)
  })

  it('ignores non-finite metrics without discarding other valid readings', () => {
    const rows = [day('2026-12-01', { production: NaN, importTotal: Infinity }), day('2026-12-02')]
    expect(metric(rows, 'production').lowest?.date).toEqual(rows[1].date)
    expect(metric(rows, 'consumption').lowest?.date).toEqual(rows[1].date)
  })

  it('has empty records rather than fabricated zero extrema', () => {
    const result = dailyRecords([], options)
    expect(result.rows).toEqual([])
    expect(result.metrics).toHaveLength(7)
    expect(result.metrics.every((record) => !record.lowest && !record.highest)).toBe(true)
  })
})

describe('Records UI', () => {
  it.each(['en', 'uk'] as const)('renders accessible trigger, the outage metric, and inline units in %s', (lang) => {
    const button = renderToStaticMarkup(createElement(RecordsButton, { lang, onClick: () => {}, isOpen: false, disabled: true }))
    expect(button).toContain(`aria-label="${lang === 'uk' ? 'Рекорди' : 'Records'}"`)
    expect(button).toContain('disabled=""')
    const markup = renderToStaticMarkup(createElement(RecordsModal, {
      rows: [day('2026-12-01'), day('2026-12-02', { production: 150 })], options, ...emptyGrid,
      lang, t: labels, onClose: () => {},
    }))
    expect(markup).toContain('role="dialog"')
    expect(markup).toContain('aria-describedby="records-note"')
    expect(markup).toMatch(/class="info-modal-body"[^>]*tabindex="0"/)
    expect(markup).toContain('class="icon-button info-modal-close-top"')
    expect(markup).toContain('<div class="info-modal-actions"><button type="button" class="icon-button" aria-label="Close">')
    expect((markup.match(/<option /g) ?? [])).toHaveLength(8)
    expect(markup).toContain(lang === 'uk' ? 'Відключення' : 'Outages')
    expect((markup.match(/<time /g) ?? [])).toHaveLength(2)
    expect(markup).toContain(lang === 'uk' ? 'Найменше' : 'Lowest')
    expect(markup).not.toContain('Compare:')
    expect(markup).toContain(`100.00<span class="records-unit"> ${lang === 'uk' ? 'кВт·г' : 'kWh'}</span>`)
    expect(markup).toContain('value="10"')
    expect(markup).toContain('lucide-chevron-down')
  })

  it('formats English dates with a short month name', () => {
    const markup = renderToStaticMarkup(createElement(RecordsModal, {
      rows: [day('2026-08-21')], options, ...emptyGrid, lang: 'en', t: labels, onClose: () => {},
    }))
    expect(markup).toContain('Aug 21, 2026')
    expect(markup).not.toContain('21/08/2026')
  })

  it('defaults to ten ranked days, supports custom N and keeps latest ties first', () => {
    const rows = Array.from({ length: 20 }, (_, index) => day(`2026-11-${String(index + 1).padStart(2, '0')}`, { production: index % 2 }))
    const defaults = metric(rows, 'production')
    expect(defaults.highestDays).toHaveLength(10)
    expect(defaults.highestDays[0].date).toEqual(rows[19].date)
    expect(defaults.lowestDays[0].date).toEqual(rows[18].date)
    expect(metric(rows, 'production', { ...options, limit: 3 }).highestDays).toHaveLength(3)
    expect(metric(rows, 'production', { ...options, limit: 100 }).highestDays).toHaveLength(20)
    expect(metric(rows, 'production', { ...options, limit: 0 }).highestDays).toHaveLength(10)
  })

  it('displays localized empty state without a misleading zero table', () => {
    const markup = renderToStaticMarkup(createElement(RecordsModal, {
      rows: [], options, ...emptyGrid, lang: 'uk', t: labels, onClose: () => {},
    }))
    expect(markup).toContain('ще немає збережених днів')
    expect(markup).not.toContain('<table')
  })

  it('lists complete outages even without energy rows, in Kyiv time and with sub-minute precision', () => {
    const markup = renderToStaticMarkup(createElement(RecordsModal, {
      rows: [], options, gridDays, gridBounds: ['2026-12-08', '2026-12-08'], lang: 'en', t: labels, onClose: () => {},
    }))
    expect(markup).toContain('Completed outages: 2')
    expect(markup).toContain('aria-label="Events"')
    expect(markup).toContain('Longest')
    expect(markup).toContain('Shortest')
    expect(markup).toContain('Dec 8, 2026, 00:01')
    expect(markup).toContain('>1\u00a0h 15\u00a0m<')
    expect(markup).toContain('>30\u00a0s<')
  })

  it('shows no outage records for a range outside grid history', () => {
    const markup = renderToStaticMarkup(createElement(RecordsModal, {
      rows: [], options, gridDays, gridBounds: ['2026-12-06', '2026-12-06'], lang: 'en', t: labels, onClose: () => {},
    }))
    expect(markup).toContain('No complete outages in this range yet.')
    expect(markup).not.toContain('<table')
  })
})
