import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { loadMarketPrices, type MarketPriceDay } from './data/supabase'
import { shiftDayKey } from './domain/date-range'
import { hourlyPriceStats, marketDates, marketToday, priceBand, priceBands } from './domain/market-prices'

const copy = {
  en: {
    hourly: 'Hourly prices', unit: 'UAH/kWh', today: 'Today', tomorrow: 'Tomorrow',
    date: 'Delivery date', prevDay: 'Previous day', nextDay: 'Next day', prevMonth: 'Previous month', nextMonth: 'Next month',
    min: 'Min', avg: 'Avg', max: 'Max', missing: 'No data', published: 'Published days',
    loading: 'Loading prices…', failed: 'Could not load market prices.', unpublished: 'Prices not published yet.', retry: 'Retry',
  },
  uk: {
    hourly: 'Погодинні ціни', unit: 'грн/кВт·г', today: 'Сьогодні', tomorrow: 'Завтра',
    date: 'Дата постачання', prevDay: 'Попередній день', nextDay: 'Наступний день', prevMonth: 'Попередній місяць', nextMonth: 'Наступний місяць',
    min: 'Мін', avg: 'Сер', max: 'Макс', missing: 'Немає даних', published: 'Опубліковано днів',
    loading: 'Завантаження цін…', failed: 'Не вдалося завантажити ринкові ціни.', unpublished: 'Ціни ще не опубліковано.', retry: 'Повторити',
  },
} as const

type Lang = keyof typeof copy
const hours = Array.from({ length: 24 }, (_, hour) => hour)
const bandLabels = priceBands.map((limit, index) => index ? `${priceBands[index - 1]}–${limit}` : `<${limit}`)
bandLabels.push(`${priceBands.at(-1)}+`)
const locale = (lang: Lang) => lang === 'uk' ? 'uk-UA' : 'en-US'
const priceFormats = {
  en: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 }),
  uk: new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 5 }),
}

function hourLabel(price: number, hour: number, lang: Lang) {
  return `${interval(hour)} · ${priceFormats[lang].format(price)} ${copy[lang].unit}`
}

interface MarketPricesViewProps {
  readonly lang: Lang
  readonly t: Readonly<Record<string, string>>
  readonly refresh: number
  readonly onLoadingChange: (loading: boolean) => void
}

interface MonthResult {
  readonly month: string
  readonly days: readonly MarketPriceDay[] | null
}

export function MarketPricesView({ lang, t, refresh, onLoadingChange }: MarketPricesViewProps) {
  const labels = copy[lang]
  const today = marketToday()
  const tomorrow = shiftDayKey(today, 1)
  const [date, setDate] = useState(today)
  const [monthly, setMonthly] = useState(true)
  const [hour, setHour] = useState<number>()
  const [result, setResult] = useState<MonthResult>()
  const [attempt, setAttempt] = useState(0)
  const month = date.slice(0, 7)
  const days = result?.month === month ? result.days : undefined

  useEffect(() => {
    const controller = new AbortController()
    onLoadingChange(true)
    loadMarketPrices(month, controller.signal).then(
      days => { if (!controller.signal.aborted) setResult({ month, days }) },
      () => { if (!controller.signal.aborted) setResult({ month, days: null }) },
    ).finally(() => {
      if (!controller.signal.aborted) onLoadingChange(false)
    })
    return () => controller.abort()
  }, [month, attempt, refresh, onLoadingChange])

  const selectDate = (next: string, selectedHour?: number) => {
    if (!next || next > tomorrow || next.length !== 10) return
    if (monthly) window.scrollTo(0, 0)
    setDate(next)
    setHour(selectedHour)
    setMonthly(false)
  }
  const retry = () => {
    setResult(undefined)
    setAttempt(value => value + 1)
  }
  const prices = days?.find(day => day.date === date)?.prices
  const dates = marketDates(month)
  const previousMonth = shiftDayKey(dates[0], -1)
  const nextMonth = shiftDayKey(dates.at(-1)!, 1)
  const changeMonth = (day: string) => {
    setDate(day)
    setHour(undefined)
  }
  const monthLabel = new Intl.DateTimeFormat(locale(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(dates[0]))

  return (
    <section className="market-prices-view" aria-label={t.marketPrices}>
      <div className="section-heading market-heading">
        <div>
          <h2>{t.marketPrices}</h2>
        </div>
        <div className="segmented market-switch" role="group" aria-label={t.marketPrices}>
          <button type="button" aria-pressed={!monthly} className={!monthly ? 'selected' : ''} onClick={() => setMonthly(false)}>{t.day}</button>
          <button type="button" aria-pressed={monthly} className={monthly ? 'selected' : ''} onClick={() => setMonthly(true)}>{t.month}</button>
        </div>
      </div>
      <section className="market-panel" aria-label={monthly ? monthLabel : labels.hourly}>
        {monthly ? (
          <div className="market-header">
            <div className="market-date-nav">
              <button className="icon-button" type="button" aria-label={labels.prevMonth}
                onClick={() => changeMonth(previousMonth)}><ChevronLeft size={16} /></button>
              <strong>{monthLabel}</strong>
              <button className="icon-button" type="button" aria-label={labels.nextMonth} disabled={nextMonth > tomorrow}
                onClick={() => changeMonth(nextMonth)}><ChevronRight size={16} /></button>
            </div>
            {days ? <span className="market-published">
              <span>{labels.published}: </span>{days.length}<span aria-hidden="true"> / {dates.length}</span>
            </span> : null}
          </div>
        ) : (
          <>
            <div className="market-header"><strong>{labels.hourly}</strong><span>{labels.unit}</span></div>
            <div className="market-toolbar">
              <div className="segmented market-switch" role="group" aria-label={labels.date}>
                {([today, tomorrow] as const).map((key, index) => (
                  <button key={key} type="button" aria-pressed={key === date} className={key === date ? 'selected' : ''}
                    onClick={() => selectDate(key)}>{index ? labels.tomorrow : labels.today}</button>
                ))}
              </div>
              <div className="market-date-nav">
                <button className="icon-button" type="button" aria-label={labels.prevDay}
                  onClick={() => selectDate(shiftDayKey(date, -1))}><ChevronLeft size={16} /></button>
                <input type="date" aria-label={labels.date} value={date} max={tomorrow}
                  onChange={event => selectDate(event.target.value)} />
                <button className="icon-button" type="button" aria-label={labels.nextDay} disabled={date >= tomorrow}
                  onClick={() => selectDate(shiftDayKey(date, 1))}><ChevronRight size={16} /></button>
              </div>
            </div>
          </>
        )}
        {days === undefined ? <div className="market-status" role="status">{labels.loading}</div>
          : days === null || (!monthly && !prices) ? (
            <div className="market-status" role="status">
              {days === null ? labels.failed : date >= today ? labels.unpublished : labels.missing}
              <button className="ghost-button" type="button" onClick={retry}>{labels.retry}</button>
            </div>
          ) : monthly ? (
            <MarketHeatmap lang={lang} dates={dates} days={days} selected={date} dayLabel={t.day} onSelect={selectDate} />
          ) : prices ? <MarketPriceChart key={date} lang={lang} prices={prices} initialHour={hour} /> : null}
      </section>
      {monthly ? (
        <div className="market-legend">
          <span>{labels.unit}</span>
          {bandLabels.map((label, band) => (
            <span key={label}><i data-band={band} />{label}</span>
          ))}
          <span><i data-band="missing" />{labels.missing}</span>
        </div>
      ) : null}
    </section>
  )
}

interface MarketPriceChartProps {
  readonly prices: readonly number[]
  readonly lang: Lang
  readonly initialHour?: number
}

export function MarketPriceChart({ prices, lang, initialHour }: MarketPriceChartProps) {
  const { min, max, minHour, maxHour, average, lower, upper, ticks } = hourlyPriceStats(prices)
  const [active, setActive] = useState(initialHour)
  const labels = copy[lang]
  const money = (price: number) => `₴${price.toLocaleString(locale(lang), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const position = (value: number) => (value - lower) * 100 / (upper - lower)
  const inspect = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    setActive(Math.min(23, Math.max(0, Math.floor((event.clientX - bounds.left) * 24 / bounds.width))))
  }

  return <>
    <div className="market-plot">
      <div className="market-y" aria-hidden="true">{ticks.map(tick => <span key={tick}>{tick}</span>)}</div>
      <div className="market-bars" onPointerDown={inspect} onPointerMove={inspect}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setActive(undefined) }}
        onBlur={() => setActive(undefined)}>
        <div className="market-lines" aria-hidden="true">{ticks.map(tick => <i key={tick} />)}</div>
        {prices.map((price, hour) => (
          <button key={hour} type="button" aria-label={hourLabel(price, hour, lang)} aria-pressed={active === hour}
            onFocus={() => setActive(hour)} onClick={() => setActive(hour)}
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              const next = event.key === 'ArrowLeft' ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling
              if (next instanceof HTMLButtonElement) next.focus()
            }}>
            <span style={{ bottom: `${position(Math.min(price, 0))}%`, height: price ? `max(1px, ${Math.abs(price) * 100 / (upper - lower)}%)` : 0 }} />
          </button>
        ))}
        {active !== undefined ? <span role="tooltip" className="market-tooltip"
          style={{ left: `clamp(5rem, ${(active + 0.5) * 100 / 24}%, 100% - 5rem)`, top: position(prices[active]) > 75 ? '65%' : '5%' }}>
          {interval(active)}<br />{priceFormats[lang].format(prices[active])} {labels.unit}
        </span> : null}
      </div>
      <div className="market-x" aria-hidden="true">{['00', '04', '08', '12', '16', '20', '24'].map(label => <span key={label}>{label}</span>)}</div>
    </div>
    <dl className="market-stats">
      <div><dt>{labels.min}</dt><dd>{money(min)}</dd><small>{clock(minHour)}</small></div>
      <div><dt>{labels.avg}</dt><dd>{money(average)}</dd></div>
      <div><dt>{labels.max}</dt><dd>{money(max)}</dd><small>{clock(maxHour)}</small></div>
    </dl>
  </>
}

interface MarketHeatmapProps {
  readonly dates: readonly string[]
  readonly days: readonly MarketPriceDay[]
  readonly selected: string
  readonly dayLabel: string
  readonly lang: Lang
  readonly onSelect: (date: string, hour?: number) => void
}

export function MarketHeatmap({ dates, days, selected, dayLabel, lang, onSelect }: MarketHeatmapProps) {
  const byDate = new Map(days.map(day => [day.date, day.prices]))
  const dateFormat = new Intl.DateTimeFormat(locale(lang), { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <div className="market-heatmap" role="region" aria-label={copy[lang].hourly}>
      <div className="market-heat-row market-heat-head" aria-hidden="true">
        <span>{dayLabel}</span>{hours.map(hour => <span key={hour}>{hour % 4 === 0 ? String(hour).padStart(2, '0') : ''}</span>)}
      </div>
      {dates.map(date => {
        const prices = byDate.get(date)
        const label = dateFormat.format(new Date(date))
        return (
          <button key={date} className="market-heat-row" type="button" aria-pressed={selected === date}
            aria-label={prices ? label : `${label}: ${copy[lang].missing}`} disabled={!prices}
            onClick={event => {
              const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-hour]')
              onSelect(date, cell ? Number(cell.dataset.hour) : undefined)
            }}>
            <span>{label}</span><span aria-hidden="true">{Number(date.slice(-2))}</span>
            {hours.map(hour => (
              <span key={hour} className="market-heat-cell" data-band={priceBand(prices?.[hour])}
                data-hour={hour} title={prices ? `${label} · ${hourLabel(prices[hour], hour, lang)}` : undefined} />
            ))}
          </button>
        )
      })}
    </div>
  )
}

function clock(hour: number) {
  return `${String(hour).padStart(2, '0')}:00`
}

function interval(hour: number) {
  return `${clock(hour)}–${clock(hour + 1)}`
}
