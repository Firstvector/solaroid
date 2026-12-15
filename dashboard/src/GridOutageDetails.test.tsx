import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GridHistoryDay, GridHistorySpan } from './domain/types'
import { GridOutageDetails } from './GridOutageDetails'

function span(state: GridHistorySpan['state'], from: string, until: string, starts = false): GridHistorySpan {
  return { from, until, state, ...(starts ? { confirmedStart: true } : {}) }
}

// Kyiv time: an overnight outage from Dec 12 23:40 to Dec 13 01:10, two short ones, and one still going on Dec 14.
const days: readonly GridHistoryDay[] = [
  { date: '2026-12-12', observedUntil: '2026-12-12T22:00:00Z', spans: [
    span('on', '2026-12-11T22:00:00Z', '2026-12-12T21:40:00Z'),
    span('off', '2026-12-12T21:40:00Z', '2026-12-12T22:00:00Z', true),
  ] },
  { date: '2026-12-13', observedUntil: '2026-12-13T22:00:00Z', spans: [
    span('off', '2026-12-12T22:00:00Z', '2026-12-12T23:10:00Z'),
    span('on', '2026-12-12T23:10:00Z', '2026-12-13T09:45:00Z'),
    span('off', '2026-12-13T09:45:00Z', '2026-12-13T09:48:00Z', true),
    span('on', '2026-12-13T09:48:00Z', '2026-12-13T10:06:10Z'),
    span('off', '2026-12-13T10:06:10Z', '2026-12-13T10:06:15Z', true),
    span('on', '2026-12-13T10:06:15Z', '2026-12-13T22:00:00Z'),
  ] },
  { date: '2026-12-14', observedUntil: '2026-12-14T10:00:00Z', spans: [
    span('on', '2026-12-13T22:00:00Z', '2026-12-14T07:00:00Z'),
    span('off', '2026-12-14T07:00:00Z', '2026-12-14T10:00:00Z', true),
  ] },
]
const asOf = Date.parse('2026-12-14T10:00:00Z')
const render = (period: string, lang: 'en' | 'uk' = 'en', source = days) =>
  renderToStaticMarkup(createElement(GridOutageDetails, { days: source, period, asOf, lang }))

describe('Grid outage details', () => {
  it('lists the days of a month, latest first, with only the latest one open', () => {
    const markup = render('2026-12')

    expect(markup.match(/<h3>/g)).toHaveLength(3)
    expect(markup.indexOf('>Dec 14<')).toBeLessThan(markup.indexOf('>Dec 13<'))
    expect(markup.indexOf('>Dec 13<')).toBeLessThan(markup.indexOf('>Dec 12<'))
    expect(markup.match(/aria-expanded="(true|false)"/g)).toEqual([
      'aria-expanded="true"', 'aria-expanded="false"', 'aria-expanded="false"',
    ])
    expect(markup).toContain('<span>3 h</span><span class="grid-outage-share">25%</span>')
    expect(markup).toContain('<span>1 h 13 m</span><span class="grid-outage-share">5%</span>')
    expect(markup.match(/<li>/g)).toHaveLength(1)
    expect(markup).toContain('>09:00</time> – now')
    expect(markup).not.toContain('grid-outage-footnote')
  })

  it('shows a single day open, from morning to night, cut at midnight', () => {
    const markup = render('2026-12-13')

    expect(markup).not.toContain('aria-expanded')
    expect(markup).toContain('>Off-grid</span>')
    expect([...markup.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map(([, text]) => text)).toEqual([
      '00:00', '01:10', '11:45', '11:48', '12:06:10', '12:06:15',
    ])
    expect(markup).toContain('>1 h 10 m<')
    expect(markup).toContain('>5 s<')
    expect(render('2026-12-12')).toContain('>24:00</time>')
  })

  it('draws time in proportion to the day and leaves unobserved time blank', () => {
    expect(render('2026-12-14')).toContain(
      '<i class="is-on" style="left:0.000%;width:37.500%"></i><i style="left:37.500%;width:12.500%"></i></span>',
    )
  })

  it('marks the real hours on a day when the clock changes', () => {
    const markup = render('2026-10-25', 'en', [{ date: '2026-10-25', observedUntil: '2026-10-25T22:00:00Z', spans: [
      span('off', '2026-10-25T09:00:00Z', '2026-10-25T10:00:00Z', true),
    ] }])

    expect(markup.match(/<i [^>]*left:[\d.]+%"><\/i>/g)).toHaveLength(26)
    expect(markup).toContain('<span style="left:28.000%">6</span>')
    expect(markup).toContain('<span style="left:100.000%">24</span>')
  })

  it('names unknown boundaries and explains gaps', () => {
    const markup = render('2026-12-13', 'uk', [{ date: '2026-12-13', observedUntil: '2026-12-13T10:00:00Z', spans: [
      span('off', '2026-12-13T09:30:00Z', '2026-12-13T09:35:00Z'),
      span('unavailable', '2026-12-13T09:35:00Z', '2026-12-13T10:00:00Z'),
    ] }])

    expect(markup).toContain('>11:30</time>')
    expect(markup).toContain('>11:35</time>')
    expect(markup).toContain('Початок невідомий · Кінець невідомий')
    expect(markup).toContain('>5 хв<')
    expect(markup).toContain('Прогалини не додаємо до тривалості.')
  })

  it('renders a localized empty state without a list', () => {
    const markup = render('2026-11', 'uk')
    expect(markup).toContain('За цей період відключень не зафіксовано.')
    expect(markup).not.toContain('<ul')
  })
})
