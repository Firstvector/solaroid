import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Trophy, X } from 'lucide-react'
import { dailyRecords } from './domain/formulas'
import type { Currency } from './domain/money'
import type { DailyRecord, DailyRecordMetric, DailyRecordsOptions, MonthRow } from './domain/types'

type Lang = 'en' | 'uk'

const copy = {
  en: {
    title: 'Records', lowest: 'Lowest', highest: 'Highest', metric: 'Metric',
    solarCoverage: 'Solar coverage',
    note: 'Recorded days only. Today and the launch day are excluded. Ties show the latest day first.',
    empty: 'No recorded days in this range yet. Today and the launch day are excluded.',
    days: 'Days', recorded: 'Recorded days', date: 'Date', invalidCount: 'Enter a whole number above zero.',
  },
  uk: {
    title: 'Рекорди', lowest: 'Найменше', highest: 'Найбільше', metric: 'Показник',
    solarCoverage: 'Покриття з сонця',
    note: 'Лише збережені дні, без сьогодні та дня запуску. Однакові значення: спочатку найновіший день.',
    empty: 'У цьому діапазоні ще немає збережених днів. Сьогодні та день запуску виключено.',
    days: 'Днів', recorded: 'Збережено днів', date: 'Дата', invalidCount: 'Введіть ціле число більше нуля.',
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
  readonly lang: Lang
  readonly t: Readonly<Record<string, string>>
  readonly onClose: () => void
}

function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function RecordsModal({ rows, options, lang, t, onClose }: RecordsModalProps) {
  const content = copy[lang]
  const [metric, setMetric] = useState<DailyRecordMetric>('production')
  const [direction, setDirection] = useState<'lowest' | 'highest'>('highest')
  const [limit, setLimit] = useState('10')
  const count = Number(limit)
  const validCount = Number.isInteger(count) && count > 0
  const records = useMemo(() => dailyRecords(rows, { ...options, limit: validCount ? count : 10 }), [rows, options, count, validCount])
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
  const moneyNumber = new Intl.NumberFormat(lang === 'uk' ? 'uk-UA' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })
  const currency: Currency = options.currency
  const labels: Record<DailyRecordMetric, string> = {
    production: t.production, consumption: t.consumed, import: t.import, export: t.export,
    losses: t.losses, solarCoverage: content.solarCoverage, roi: t.roi,
  }
  const unit = (record: DailyRecord) => record.unit === 'money' ? currency === 'USD' ? '$' : '₴'
    : record.unit === 'percent' ? '%' : lang === 'uk' ? 'кВт·г' : 'kWh'
  const rangeStart = options.from ?? rows[0]?.date
  const rangeEnd = options.to ?? rows.at(-1)?.date
  const range = rangeStart && rangeEnd ? `${date.format(rangeStart)} – ${date.format(rangeEnd)}` : ''
  const selected = records.metrics.find((record) => record.metric === metric)!
  const values = direction === 'highest' ? selected.highestDays : selected.lowestDays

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
                <select value={metric} aria-label={content.metric} onChange={(event) => setMetric(event.target.value as DailyRecordMetric)}>
                  {records.metrics.map((record) => <option key={record.metric} value={record.metric}>{labels[record.metric]}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </label>
            <label className="records-count-field">
              <span>{content.days}</span>
              <input type="number" inputMode="numeric" min="1" step="1" value={limit} aria-label={content.days}
                aria-invalid={!validCount} aria-describedby={!validCount ? 'records-count-error' : undefined}
                onChange={(event) => setLimit(event.target.value)} />
            </label>
          </div>
          <div className="records-order" role="group" aria-label={content.title}>
            {(['highest', 'lowest'] as const).map((value) => <button key={value} type="button"
              className={direction === value ? 'active' : undefined} aria-pressed={direction === value}
              onClick={() => setDirection(value)}>{content[value]}</button>)}
          </div>
          {!validCount ? <p id="records-count-error" className="records-note" role="status">{content.invalidCount}</p> : null}
          {records.rows.length ? (
            <>
              <p className="records-count">{content.recorded}: {records.rows.length}</p>
              {validCount ? (
                <div className="chart-inspector records-inspector">
                  <table className="chart-inspector-table is-two-column records-table">
                    <thead><tr><th scope="col">{content.date}</th><th scope="col">{t.value}</th></tr></thead>
                    <tbody>
                      {values.map((value) => (
                        <tr key={dayKey(value.date)}>
                          <th scope="row"><time dateTime={dayKey(value.date)}>{date.format(value.date)}</time></th>
                          <td><span className="records-value">{(selected.unit === 'money' ? moneyNumber : number).format(value.value)}<span className="records-unit"> {unit(selected)}</span></span></td>
                        </tr>
                      ))}
                      {!values.length ? <tr><td colSpan={2}>—</td></tr> : null}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : null}
          <p id="records-note" className="records-note">{records.rows.length ? content.note : content.empty}</p>
        </div>
      </section>
    </div>
  )
}
