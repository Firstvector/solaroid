import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GridOutage } from './domain/formulas'
import { GridOutageDetails } from './GridOutageDetails'

function outage(firstDate: string, start: string, end: string, overrides: Partial<GridOutage> = {}): GridOutage {
  const from = Date.parse(start)
  const until = Date.parse(end)
  return {
    from, until, firstDate, lastDate: firstDate, observedMs: until - from,
    confirmedStart: true, end: 'confirmed', partial: false, ...overrides,
  }
}

const render = (outages: readonly GridOutage[], lang: 'en' | 'uk' = 'en') =>
  renderToStaticMarkup(createElement(GridOutageDetails, { outages, lang }))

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
