import { useState, type CSSProperties } from 'react'
import { flushSync } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import {
  HOUR_MS, gridOutageDays, gridPeriodTotals, gridTimeShares,
  type GridDayOutage, type GridOutageDay,
} from './domain/formulas'
import type { GridHistoryDay } from './domain/types'
import { formatGridDuration, formatGridShare } from './format-grid-duration'

const copy = {
  en: {
    offGrid: 'Off-grid',
    now: 'now',
    startUnknown: 'Start unknown',
    endUnknown: 'End unknown',
    incomplete: 'Incomplete',
    empty: 'No outages observed in this period.',
    note: 'Only confirmed starts count. Durations exclude gaps.',
  },
  uk: {
    offGrid: 'Без мережі',
    now: 'зараз',
    startUnknown: 'Початок невідомий',
    endUnknown: 'Кінець невідомий',
    incomplete: 'Неповні дані',
    empty: 'За цей період відключень не зафіксовано.',
    note: 'Рахуємо лише зафіксовані початки. Прогалини не додаємо до тривалості.',
  },
} as const

const timeZone = 'Europe/Kyiv'
const timeOptions = { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
const minuteTime = new Intl.DateTimeFormat('en-GB', timeOptions)
const secondTime = new Intl.DateTimeFormat('en-GB', { ...timeOptions, second: '2-digit' })

interface GridOutageDetailsProps {
  readonly days: readonly GridHistoryDay[]
  /** `YYYY-MM` lists the month's days; `YYYY-MM-DD` shows one day. */
  readonly period: string
  readonly asOf: number
  readonly lang: 'en' | 'uk'
}

export function GridOutageDetails({ days, period, asOf, lang }: GridOutageDetailsProps) {
  const t = copy[lang]
  const outageDays = gridOutageDays(days, period)
  const [openDate, setOpenDate] = useState(outageDays.at(-1)?.date)
  if (!outageDays.length) return <p>{t.empty}</p>

  const single = outageDays[0].date === period
  const dayLabel = new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-US', { timeZone, month: 'short', day: 'numeric' })
  const { periods } = gridPeriodTotals(days, outageDays.map(({ date }) => date), false)
  const latestFirst = outageDays.map((day, index) => ({ day, totals: periods[index].totals })).reverse()

  const toggle = (date: string, button: HTMLElement) => {
    const top = button.getBoundingClientRect().top
    flushSync(() => setOpenDate((current) => current === date ? undefined : date))
    // Closing a day above would otherwise move the pressed one away from the finger.
    const scroller = button.closest('.info-modal-body')
    if (scroller) scroller.scrollTop += button.getBoundingClientRect().top - top
  }

  return (
    <div className="info-stack">
      <div className="grid-outage-days">
        {latestFirst.map(({ day, totals }) => {
          const { date } = day
          const share = gridTimeShares(totals, [date, date], 'daily', asOf)?.off
          return (
            <OutageDay key={date} day={day} lang={lang}
              label={single ? t.offGrid : dayLabel.format(day.from)}
              total={formatGridDuration(totals?.offMs, lang, 'minute')}
              share={formatGridShare(share, 0)}
              open={openDate === date}
              onToggle={single ? undefined : (button) => toggle(date, button)} />
          )
        })}
      </div>
      {outageDays.some(({ outages }) => outages.some(({ partial }) => partial)) ? (
        <p className="grid-outage-footnote">{t.note}</p>
      ) : null}
    </div>
  )
}

interface OutageDayProps {
  readonly day: GridOutageDay
  readonly lang: 'en' | 'uk'
  readonly label: string
  readonly total: string
  readonly share: string
  readonly open: boolean
  readonly onToggle?: (button: HTMLElement) => void
}

function OutageDay({ day, lang, label, total, share, open, onToggle }: OutageDayProps) {
  const [hovered, setHovered] = useState<number>()
  const [locked, setLocked] = useState<number>()
  const active = open ? hovered ?? locked : undefined
  const isDimmed = (index: number) => active !== undefined && active !== index

  const percent = (time: number) => `${((time - day.from) / (day.until - day.from) * 100).toFixed(3)}%`
  const position = (from: number, until: number): CSSProperties => ({
    left: percent(from), width: percent(day.from + until - from),
  })
  const heading = (
    <>
      <span className="grid-outage-heading">
        <span className="grid-outage-date">
          {label}{onToggle ? <ChevronRight size={12} aria-hidden="true" /> : null}
        </span>
        <span>{total}</span>
        <span className="grid-outage-share">{share}</span>
      </span>
      <span className="grid-outage-bar" aria-hidden="true">
        {day.on.map(({ from, until }) => <i key={from} className="is-on" style={position(from, until)} />)}
        {day.outages.map((outage, index) => outage.spans.map(({ from, until }) => (
          <i key={from} className={isDimmed(index) ? 'is-dimmed' : undefined} style={position(from, until)} />
        )))}
      </span>
    </>
  )

  return (
    <section className={`grid-outage-day${open ? ' is-open' : ''}`}>
      {onToggle ? (
        <h3>
          <button type="button" className="grid-outage-toggle" aria-expanded={open}
            onClick={(event) => onToggle(event.currentTarget)}>{heading}</button>
        </h3>
      ) : heading}
      {open ? (
        <>
          <HourScale day={day} percent={percent} />
          <ul className="grid-outage-events" role="list">
            {day.outages.map((outage, index) => (
              <li key={outage.from}>
                <button type="button" className={`grid-outage-event${isDimmed(index) ? ' is-dimmed' : ''}`}
                  aria-pressed={locked === index}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse') setHovered(index)
                  }}
                  onPointerLeave={() => setHovered(undefined)}
                  onClick={() => setLocked(locked === index ? undefined : index)}>
                  <OutageRange outage={outage} dayUntil={day.until} lang={lang} />
                  <span className="grid-outage-duration">{formatGridDuration(outage.observedMs, lang, 'minute')}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}

interface OutageRangeProps {
  readonly outage: GridDayOutage
  readonly dayUntil: number
  readonly lang: 'en' | 'uk'
}

function OutageRange({ outage, dayUntil, lang }: OutageRangeProps) {
  const { from, until, confirmedStart, end, partial } = outage
  const t = copy[lang]
  const time = until - from < 60_000 ? secondTime : minuteTime
  const note = [
    !confirmedStart && t.startUnknown,
    end === 'unknown' && t.endUnknown,
  ].filter(Boolean).join(' · ') || (partial ? t.incomplete : '')

  return (
    <span className="grid-outage-range">
      <time dateTime={new Date(from).toISOString()}>{time.format(from)}</time>
      {' – '}
      {end === 'ongoing' ? t.now : (
        <time dateTime={new Date(until).toISOString()}>{until === dayUntil ? '24:00' : time.format(until)}</time>
      )}
      {note ? <small className="grid-outage-note">{note}</small> : null}
    </span>
  )
}

interface HourScaleProps {
  readonly day: GridOutageDay
  readonly percent: (time: number) => string
}

function HourScale({ day, percent }: HourScaleProps) {
  // Clock changes make a 23 or 25 hour day, so read each mark's hour from the clock.
  const marks = Array.from({ length: (day.until - day.from) / HOUR_MS + 1 }, (_, index) => {
    const time = day.from + index * HOUR_MS
    return { time, hour: time === day.until ? 24 : Number(minuteTime.format(time).slice(0, 2)) }
  })

  return (
    <div className="grid-outage-scale" aria-hidden="true">
      {marks.map(({ time, hour }) => <i key={time} className={hour % 6 ? undefined : 'is-major'} style={{ left: percent(time) }} />)}
      {marks.filter(({ hour }) => hour % 6 === 0).map(({ time, hour }) => <span key={time} style={{ left: percent(time) }}>{hour}</span>)}
    </div>
  )
}
