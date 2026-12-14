import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { gridOutages, type GridOutage } from './domain/formulas'
import type { GridHistoryDay } from './domain/types'
import { GridOutageDetails } from './GridOutageDetails'

function outage(firstDate: string, start: string, end: string, overrides: Partial<GridOutage> = {}): GridOutage {
  const from = Date.parse(start)
  const until = Date.parse(end)
  return {
    from, until, firstDate, lastDate: firstDate, observedMs: until - from,
    confirmedStart: true, end: 'confirmed', partial: false, ...overrides,
  }
}

const asOf = Date.parse('2026-12-14T10:00:00Z')
const render = (outages: readonly GridOutage[], lang: 'en' | 'uk' = 'en', days: readonly GridHistoryDay[] = []) =>
  renderToStaticMarkup(createElement(GridOutageDetails, { outages, days, asOf, lang }))

describe('Grid outage details', () => {
  it('groups by Kyiv start day, shows short events to the second, and keeps overnight events together', () => {
    const markup = render([
      outage('2026-12-12', '2026-12-12T21:40:00Z', '2026-12-12T23:10:00Z', { lastDate: '2026-12-13' }),
      outage('2026-12-13', '2026-12-13T09:45:00Z', '2026-12-13T09:48:00Z'),
      outage('2026-12-13', '2026-12-13T10:06:10Z', '2026-12-13T10:06:15Z'),
    ])

    expect(markup).not.toContain('<table')
    expect(markup.match(/<h3>/g)).toHaveLength(2)
    expect(markup.indexOf('Sun, Dec 13')).toBeLessThan(markup.indexOf('Sat, Dec 12'))
    expect(markup.indexOf('12:06:10</time>')).toBeLessThan(markup.indexOf('11:45</time>'))
    expect(markup).toContain('>12:06:15</time>')
    expect(markup).toContain('>11:48</time>')
    expect(markup).toContain('>Dec 13, 01:10</time>')
    expect(markup).toContain('>1\u00a0h 30\u00a0m<')
    expect(markup).toContain('>5\u00a0s<')
    expect(markup.match(/<li>/g)).toHaveLength(3)
    expect(markup).not.toContain('grid-outage-footnote')
  })

  it('labels a midnight end date even when the last observed off span is on the previous day', () => {
    const markup = render([outage('2026-12-31', '2026-12-31T21:55:00Z', '2026-12-31T22:00:00Z')])
    expect(markup).toContain('Thu, Dec 31, 2026')
    expect(markup).toContain('>Jan 1, 2027, 00:00</time>')
  })

  it('summarizes durations and shares below each Kyiv day without counting gaps', () => {
    const days: readonly GridHistoryDay[] = [
      { date: '2026-12-13', observedUntil: '2026-12-13T22:00:00Z', spans: [
        { state: 'on', from: '2026-12-12T22:00:00Z', until: '2026-12-13T10:00:00Z' },
        { state: 'off', from: '2026-12-13T10:00:00Z', until: '2026-12-13T16:00:00Z', confirmedStart: true },
        { state: 'unavailable', from: '2026-12-13T16:00:00Z', until: '2026-12-13T22:00:00Z' },
      ] },
      { date: '2026-12-14', observedUntil: '2026-12-14T10:00:00Z', spans: [
        { state: 'on', from: '2026-12-13T22:00:00Z', until: '2026-12-14T07:00:00Z' },
        { state: 'off', from: '2026-12-14T07:00:00Z', until: '2026-12-14T10:00:00Z', confirmedStart: true },
      ] },
    ]
    const markup = render(gridOutages(days), 'en', days)
    const summaries = markup.match(/<\/ul><div class="grid-outage-summary".*?<\/div>/g) ?? []

    expect(summaries).toHaveLength(2)
    expect(summaries[0]).toContain('On-grid: 9\u00a0h · 75%, Off-grid: 3\u00a0h · 25%')
    expect(summaries[1]).toContain('On-grid: 12\u00a0h · 50%, Off-grid: 6\u00a0h · 25%')
    expect(summaries[0]).toContain('class="grid-outage-share-on" aria-hidden="true">9\u00a0h · 75%</span>')
    expect(summaries[0]).toContain('class="grid-outage-share-off" aria-hidden="true">3\u00a0h · 25%</span>')
    expect(summaries[0]).not.toContain('>On-grid:')
  })

  it('retains observed times and names incomplete boundaries and ongoing events', () => {
    const markup = render([
      outage('2026-12-13', '2026-12-13T09:30:00Z', '2026-12-13T09:35:00Z', {
        confirmedStart: false, end: 'unknown', partial: true,
      }),
      outage('2026-12-13', '2026-12-13T10:00:00Z', '2026-12-13T10:10:00Z', { end: 'ongoing' }),
    ], 'uk')

    expect(markup).toContain('>11:30</time>')
    expect(markup).toContain('>11:35</time>')
    expect(markup).toContain('Початок невідомий · Кінець невідомий')
    expect(markup).toContain('Триває')
    expect(markup).toContain('>5\u00a0хв<')
    expect(markup).toContain('Прогалини не додаємо до тривалості.')
    expect(markup).not.toMatch(/[≤≥]/)
  })

  it('renders a localized empty state without a list', () => {
    const markup = render([], 'uk')
    expect(markup).toContain('За цей період відключень не зафіксовано.')
    expect(markup).not.toContain('<ul')
  })
})
