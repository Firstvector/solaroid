import { z } from 'zod'
import { dateUtil } from './utils/date.ts'

// Canonical UTC precision keeps ordering exact at midnight and across short changes.
const Timestamp = z.string().datetime().regex(/:\d{2}:\d{2}(?:\.\d{1,6})?Z$/).transform((value) => {
  const [second, fraction = ''] = value.slice(0, -1).split('.')
  return `${second}.${fraction.padEnd(6, '0')}Z`
})

const Span = z.object({
  from: Timestamp,
  until: Timestamp,
  state: z.enum(['on', 'off', 'unavailable']),
  confirmedStart: z.literal(true).optional(),
})

export const GridHistory = z.object({
  recordedAt: Timestamp,
  days: z.array(z.object({
    date: z.string(),
    from: Timestamp,
    until: Timestamp,
    missingPredecessor: z.literal(true).optional(),
    spans: z.array(Span).min(1),
  })).min(1),
}).refine(({ days, recordedAt }) => days.every((day, index) => {
  const { from, until, date, spans } = day
  const firstMillisecond = Date.parse(from)
  const lastMillisecond = Date.parse(until) - (until.endsWith('.000000Z') ? 1 : 0)
  return (index === 0 || date > days[index - 1].date)
    && from < until && until <= recordedAt
    && Number.isFinite(firstMillisecond) && Number.isFinite(lastMillisecond)
    && dateUtil.format.ymd(firstMillisecond) === date
    && dateUtil.format.ymd(lastMillisecond) === date
    && spans.at(-1)?.until === until
    && (!day.missingPredecessor || (index === 0 && spans[0]?.state === 'off' && !spans[0].confirmedStart))
    && spans.every((span, i) => span.from === (i === 0 ? from : spans[i - 1].until)
      && span.from < span.until
      && (!span.confirmedStart || span.state === 'off'))
}), 'Invalid grid history coverage')

export type GridHistory = z.infer<typeof GridHistory>
