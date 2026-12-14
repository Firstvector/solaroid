import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Trophy, X } from 'lucide-react'
import { dailyRecords, gridOutageRecords } from './domain/formulas'
import type { DateBounds } from './domain/date-range'
import type { Currency } from './domain/money'
import type { DailyRecord, DailyRecordMetric, DailyRecordsOptions, GridHistoryDay, MonthRow } from './domain/types'
import { formatGridDuration } from './format-grid-duration'

type Lang = 'en' | 'uk'
type RecordsMetric = DailyRecordMetric | 'outages'

const copy = {
  en: {
    title: 'Records', lowest: 'Lowest', highest: 'Highest', metric: 'Metric',
    solarCoverage: 'Solar coverage',
    note: 'Recorded days only. Today and the launch day are excluded. Ties show the latest day first.',
    empty: 'No recorded days in this range yet. Today and the launch day are excluded.',
    limit: 'Days', recorded: 'Recorded days', date: 'Date', invalidCount: 'Enter a whole number above zero.',
    outages: {
      metric: 'Outages', lowest: 'Shortest', highest: 'Longest', limit: 'Events',
      recorded: 'Completed outages', date: 'Start', duration: 'Duration',
      note: 'Only completed outages without gaps. Full duration is shown even across range boundaries. Ties show the latest start first.',
      empty: 'No complete outages in this range yet.',
    },
  },
  uk: {
    title: 'Рекорди', lowest: 'Найменше', highest: 'Найбільше', metric: 'Показник',
    solarCoverage: 'Покриття з сонця',
    note: 'Лише збережені дні, без сьогодні та дня запуску. Однакові значення: спочатку найновіший день.',
    empty: 'У цьому діапазоні ще немає збережених днів. Сьогодні та день запуску виключено.',
    limit: 'Днів', recorded: 'Збережено днів', date: 'Дата', invalidCount: 'Введіть ціле число більше нуля.',
    outages: {
      metric: 'Відключення', lowest: 'Найкоротші', highest: 'Найдовші', limit: 'Подій',
      recorded: 'Завершені відключення', date: 'Початок', duration: 'Тривалість',
      note: 'Лише завершені відключення без прогалин. Тривалість повна, навіть за межами діапазону. За рівності першою йде новіша подія.',
      empty: 'У цьому діапазоні ще немає завершених відключень без прогалин.',
    },
  },
} as const

interface RecordsButtonProps {
  readonly lang: Lang
  readonly onClick: () => void
  readonly disabled?: boolean
  readonly isOpen: boolean
}

export function RecordsButton({ lang, onClick, disabled, isOpen }: RecordsButtonProps) {
  const label = copy[lang].title
  return (
    <button type="button" className="ghost-button chart-header-action data-header-action records-trigger"
      onClick={onClick} disabled={disabled} aria-haspopup="dialog" aria-expanded={isOpen}
      aria-label={label} title={label}>
      <Trophy size={13} aria-hidden="true" />
      <span>{label}</span>
    </button>
  )
}

interface RecordsModalProps {
  readonly rows: readonly MonthRow[]
  readonly options: DailyRecordsOptions
  readonly gridDays: readonly GridHistoryDay[]
  readonly gridBounds: DateBounds
  readonly lang: Lang
  readonly t: Readonly<Record<string, string>>
  readonly onClose: () => void
}

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function RecordsModal({ rows, options, gridDays, gridBounds, lang, t, onClose }: RecordsModalProps) {
  const content = copy[lang]
  const [metric, setMetric] = useState<RecordsMetric>(() => !rows.length && gridDays.length ? 'outages' : 'production')
  const [direction, setDirection] = useState<'lowest' | 'highest'>('highest')
  const [limit, setLimit] = useState('10')
  const count = Number(limit)
  const validCount = Number.isInteger(count) && count > 0
  const recordLimit = validCount ? count : 10
  const showOutages = metric === 'outages'
  const mode = showOutages ? content.outages : content
  const records = useMemo(() => dailyRecords(rows, { ...options, limit: recordLimit }), [rows, options, recordLimit])
  const outageRecords = useMemo(
    () => showOutages ? gridOutageRecords(gridDays, gridBounds, recordLimit) : undefined,
    [showOutages, gridDays, gridBounds, recordLimit],
  )
  const rootRef = useRef<HTMLElement>(null)
  const [returnFocus] = useState(() => typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
    ? document.activeElement : null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      }
      if (event.key !== 'Tab') return
      const controls = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
      ) ?? [])
      const start = controls[0]
      const end = controls.at(-1)
      if (start && event.shiftKey && (document.activeElement === start || !rootRef.current?.contains(document.activeElement))) {
        event.preventDefault()
        end?.focus()
      } else if (end && !event.shiftKey && (document.activeElement === end || !rootRef.current?.contains(document.activeElement))) {
        event.preventDefault()
        start?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    }
  }, [returnFocus])

  useLayoutEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [])

  const number = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const locale = lang === 'uk' ? 'uk-UA' : 'en-US'
  const moneyNumber = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' })
  const currency: Currency = options.currency
  const labels: Record<DailyRecordMetric, string> = {
    production: t.production, consumption: t.consumed, import: t.import, export: t.export,
    losses: t.losses, solarCoverage: content.solarCoverage, roi: t.roi,
  }
  const unit = (record: DailyRecord) => record.unit === 'money' ? currency === 'USD' ? '$' : '₴'
    : record.unit === 'percent' ? '%' : lang === 'uk' ? 'кВт·г' : 'kWh'
  const [from, to] = gridBounds
  const rangeStart = showOutages ? from && new Date(`${from}T00:00:00`) : options.from ?? rows[0]?.date
  const rangeEnd = showOutages ? to && new Date(`${to}T00:00:00`) : options.to ?? rows.at(-1)?.date
  const range = rangeStart && rangeEnd ? `${date.format(rangeStart)} – ${date.format(rangeEnd)}` : ''
  const selected = records.metrics.find((record) => record.metric === metric)
  const recordedCount = outageRecords?.count ?? records.rows.length
  const startedAt = new Intl.DateTimeFormat(locale, {
    timeZone: 'Europe/Kyiv', day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const values = outageRecords
    ? (direction === 'highest' ? outageRecords.longest : outageRecords.shortest).map((outage) => ({
        key: outage.from,
        dateTime: new Date(outage.from).toISOString(),
        label: startedAt.format(outage.from),
        value: formatGridDuration(outage.observedMs, lang),
        unit: undefined,
      }))
    : selected
      ? (direction === 'highest' ? selected.highestDays : selected.lowestDays).map((record) => {
          const key = dayKey(record.date)
          return {
            key, dateTime: key, label: date.format(record.date),
            value: (selected.unit === 'money' ? moneyNumber : number).format(record.value),
            unit: unit(selected),
          }
        })
      : []

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section ref={rootRef} className="info-modal modal-card records-modal" role="dialog" aria-modal="true"
        aria-labelledby="records-title" aria-describedby="records-note" onMouseDown={(event) => event.stopPropagation()}>
        <div className="section-heading modal-heading">
          <div>
            <h2 id="records-title">{content.title}</h2>
            {range ? <p className="records-range">{range}</p> : null}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t.close}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="info-modal-body">
          <div className="records-controls">
            <label className="records-metric-field">
              <span>{content.metric}</span>
              <span className="records-select-wrap">
                <select value={metric} aria-label={content.metric} onChange={(event) => setMetric(event.target.value as RecordsMetric)}>
                  {records.metrics.map((record) => <option key={record.metric} value={record.metric}>{labels[record.metric]}</option>)}
                  <option value="outages">{content.outages.metric}</option>
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </label>
            <label className="records-count-field">
              <span>{mode.limit}</span>
              <input type="number" inputMode="numeric" min="1" step="1" value={limit} aria-label={mode.limit}
                aria-invalid={!validCount} aria-describedby={!validCount ? 'records-count-error' : undefined}
                onChange={(event) => setLimit(event.target.value)} />
            </label>
          </div>
          <div className="records-order" role="group" aria-label={content.title}>
            {(['highest', 'lowest'] as const).map((value) => <button key={value} type="button"
              className={direction === value ? 'active' : undefined} aria-pressed={direction === value}
              onClick={() => setDirection(value)}>{mode[value]}</button>)}
          </div>
          {!validCount ? <p id="records-count-error" className="records-note" role="status">{content.invalidCount}</p> : null}
          {recordedCount ? (
            <>
              <p className="records-count">{mode.recorded}: {recordedCount}</p>
              {validCount ? (
                <div className="chart-inspector records-inspector">
                  <table className={`chart-inspector-table is-two-column records-table${showOutages ? ' records-outage-table' : ''}`}>
                    <thead><tr><th scope="col">{mode.date}</th><th scope="col">{showOutages ? content.outages.duration : t.value}</th></tr></thead>
                    <tbody>
                      {values.map((value) => (
                        <tr key={value.key}>
                          <th scope="row"><time dateTime={value.dateTime}>{value.label}</time></th>
                          <td><span className="records-value">{value.value}{value.unit ? <span className="records-unit"> {value.unit}</span> : null}</span></td>
                        </tr>
                      ))}
                      {!values.length ? <tr><td colSpan={2}>—</td></tr> : null}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}
          <p id="records-note" className="records-note">{recordedCount ? mode.note : mode.empty}</p>
        </div>
      </section>
    </div>
  )
}
