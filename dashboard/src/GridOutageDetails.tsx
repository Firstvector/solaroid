import { gridPeriodTotals, gridTimeShares, type GridOutage } from './domain/formulas'
import type { GridHistoryDay } from './domain/types'
import { formatGridDuration, formatGridShare } from './format-grid-duration'

const copy = {
  en: {
    onGrid: 'On-grid',
    offGrid: 'Off-grid',
    ongoing: 'Ongoing',
    startUnknown: 'Start unknown',
    endUnknown: 'End unknown',
    incomplete: 'Incomplete',
    empty: 'No outages observed in this period.',
    note: 'Only confirmed starts count. Durations exclude gaps.',
  },
  uk: {
    onGrid: 'З мережею',
    offGrid: 'Без мережі',
    ongoing: 'Триває',
    startUnknown: 'Початок невідомий',
    endUnknown: 'Кінець невідомий',
    incomplete: 'Неповні дані',
    empty: 'За цей період відключень не зафіксовано.',
    note: 'Рахуємо лише зафіксовані початки. Прогалини не додаємо до тривалості.',
  },
} as const

interface GridOutageDetailsProps {
  readonly outages: readonly GridOutage[]
  readonly days: readonly GridHistoryDay[]
  readonly asOf: number
  readonly lang: 'en' | 'uk'
}

export function GridOutageDetails({ outages, days, asOf, lang }: GridOutageDetailsProps) {
  const t = copy[lang]
  if (!outages.length) return <p>{t.empty}</p>

  const locale = lang === 'uk' ? 'uk-UA' : 'en-US'
  const timeZone = 'Europe/Kyiv'
  const year = new Intl.DateTimeFormat(locale, { timeZone, year: 'numeric' })
  const showYear = year.format(outages[0].from) !== year.format(outages[outages.length - 1].until)
  const dateOptions = { timeZone, month: 'short', day: 'numeric', year: showYear ? 'numeric' : undefined } as const
  const date = new Intl.DateTimeFormat(locale, dateOptions)
  const heading = new Intl.DateTimeFormat(locale, { ...dateOptions, weekday: 'short' })
  const timeOptions = { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
  const minuteTime = new Intl.DateTimeFormat(locale, timeOptions)
  const secondTime = new Intl.DateTimeFormat(locale, { ...timeOptions, second: '2-digit' })

  const byDay = new Map<string, GridOutage[]>()
  for (const outage of [...outages].reverse()) {
    const day = byDay.get(outage.firstDate)
    if (day) day.push(outage)
    else byDay.set(outage.firstDate, [outage])
  }
  const { periods } = gridPeriodTotals(days, [...byDay.keys()].sort(), false)
  const totalsByDay = new Map(periods.map(({ key, totals }) => [key, totals]))

  return (
    <div className="info-stack">
      <div className="grid-outage-days">
        {[...byDay].map(([key, events]) => {
          const totals = totalsByDay.get(key)
          const shares = gridTimeShares(totals, [key, key], 'daily', asOf)
          const on = `${formatGridDuration(totals?.onMs, lang, 'minute')} · ${formatGridShare(shares?.on)}`
          const off = `${formatGridDuration(totals?.offMs, lang, 'minute')} · ${formatGridShare(shares?.off)}`
          return (
            <section key={key} className="grid-outage-day">
              <h3><time dateTime={key}>{heading.format(events[0].from)}</time></h3>
              <ul className="grid-outage-events" role="list">
                {events.map((outage) => {
                  const time = outage.until - outage.from < 60_000 ? secondTime : minuteTime
                  const endDate = date.format(outage.until)
                  const overnight = date.format(outage.from) !== endDate
                  const note = [
                    !outage.confirmedStart && t.startUnknown,
                    outage.end === 'unknown' && t.endUnknown,
                  ].filter(Boolean).join(' · ') || (outage.partial ? t.incomplete : '')
                  return (
                    <li key={outage.from}>
                      <div className="grid-outage-range">
                        <time dateTime={new Date(outage.from).toISOString()}>{time.format(outage.from)}</time>
                        {' \u2192 '}
                        {outage.end === 'ongoing' ? <span className="grid-outage-status">{t.ongoing}</span> : (
                          <time dateTime={new Date(outage.until).toISOString()}>{overnight ? `${endDate}, ` : ''}{time.format(outage.until)}</time>
                        )}
                      </div>
                      <span className="grid-outage-duration">{formatGridDuration(outage.observedMs, lang)}</span>
                      {note ? <small className="grid-outage-note">{note}</small> : null}
                    </li>
                  )
                })}
              </ul>
              {shares ? (
                <div className="grid-outage-summary" role="group" aria-label={`${t.onGrid}: ${on}, ${t.offGrid}: ${off}`}>
                  <span className="grid-outage-share-on" aria-hidden="true">{on}</span>
                  <span className="grid-outage-share-off" aria-hidden="true">{off}</span>
                </div>
              ) : null}
            </section>
          )
        })}
      </div>
      {outages.some((outage) => outage.partial || outage.end === 'ongoing') ? (
        <p className="grid-outage-footnote">{t.note}</p>
      ) : null}
    </div>
  )
}
