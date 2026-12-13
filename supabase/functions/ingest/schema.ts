import { z } from 'zod'
import { dateUtil } from './utils/date.ts'

const Number = z.number()
const NumberFinite = z.number().finite()
const String = z.string().trim().min(3)

const DayNight = z.object({
  day: Number,
  night: Number,
})

const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const DateTime = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)

const UtilityRecordDates = z.object({
  current: DateTime,
  previous: DateTime,
})

const WithTaxes = {
  taxes: z.array(z.tuple([String, Number])),
}

const OptionalCurrency = z.object({
  uahUsd: Number.optional(),
  uahEur: Number.optional(),
}).optional()

const OptionalMonetaryExport = z.preprocess(
  (value) => value && typeof value === 'object' &&
      !('value' in value) && !('day' in value) && !('night' in value)
    ? undefined
    : value,
  z.union([
    z.object({ value: Number, ...WithTaxes }),
    DayNight.extend(WithTaxes),
  ]).optional(),
)

const Month = z
  .string()
  .refine(dateUtil.granularity.is.month)

const Period = z.object({
  production: Number,
  // Old - number, new - day/night.
  export: z.union([Number, DayNight]),
  consumption: DayNight,
  import: DayNight,
  losses: DayNight,
})

export const Input = z.object({
  today: Period.extend({
    currency: OptionalCurrency,
  }),
  thisMonth: Period.extend({
    monetary: z.object({
      import: DayNight,
      // Old - number, new - day/night.
      export: OptionalMonetaryExport,
    }),
    utility: z.object({
      month: Month,
      import: DayNight,
      export: DayNight,
      records: UtilityRecordDates.optional(),
    }).optional(),
  }),
})

const MaxGridChanges = 20_000
const GridTimestamp = z.string().datetime({ precision: 6 })
  .refine((time) => time >= '2000-01-01' && Date.parse(time) <= Date.now() + 86_400_000, 'Invalid grid history date')

const GridInterval = z.object({
  startedAt: GridTimestamp,
  observedUntil: GridTimestamp,
  state: z.enum(['up', 'down']),
  startsAtTransition: z.boolean(),
  endKind: z.enum(['transition', 'gap', 'open']),
  timeZone: z.string().min(1).max(64),
}).strict().refine(({ startedAt, observedUntil }) => startedAt < observedUntil, {
  path: ['observedUntil'],
  message: 'Grid interval must have a positive duration',
})

export const GridHistoryInput = z.object({
  gridHistory: z.object({
    plantId: z.string().min(1).optional(),
    revision: z.number().int().positive().safe(),
    removedStarts: z.array(GridTimestamp).max(MaxGridChanges),
    intervals: z.array(GridInterval).max(MaxGridChanges),
  }).strict().refine(({ removedStarts, intervals }) => {
    const size = removedStarts.length + intervals.length
    if (!size || size > MaxGridChanges) return false
    const starts = new Set([...removedStarts, ...intervals.map(({ startedAt }) => startedAt)])
    const sorted = [...intervals].sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    return starts.size === size && sorted.every((interval, index) => (
      index === 0 || sorted[index - 1].observedUntil <= interval.startedAt
    ))
  }, 'Grid patch must contain distinct keys and non-overlapping intervals'),
}).strict()

export type GridHistoryPatch = z.infer<typeof GridHistoryInput>['gridHistory']

export const Panel = z.object({
  azimuth: NumberFinite,
  power: z.number().finite().positive(),
  slope: NumberFinite,
  elevation: NumberFinite,
  lat: NumberFinite,
  lng: NumberFinite,
  loss: NumberFinite,
  mounting: String,
})

const PvFieldId = z.string().trim().regex(/^[a-z0-9_-]{1,59}$/)

export const HistoricalPanel = Panel.extend({
  id: PvFieldId,
  modules: z.number().int().positive(),
})

export const PvChangeOperations = z.array(
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('increase_field'),
      field_id: PvFieldId,
      modules_added: z.number().int().positive(),
      power_added_w: z.number().finite().positive(),
    }),
    z.object({
      kind: z.literal('add_field'),
      field: HistoricalPanel,
    }),
    z.object({
      kind: z.literal('decrease_field'),
      field_id: PvFieldId,
      modules_removed: z.number().int().positive(),
      power_removed_w: z.number().finite().positive(),
    }),
    z.object({
      kind: z.literal('remove_field'),
      field: HistoricalPanel,
    }),
  ]),
).min(1)

export const Dam = z.object({
  result: z.array(
    z.object({
      date: DateOnly,
      prices: z.array(z.number().finite()).length(24),
    }),
  ),
})

export const CurrencyRates = z.object({
  usd: z.object({
    sell: z.coerce.number().finite().positive(),
  }),
  eur: z.object({
    sell: z.coerce.number().finite().positive(),
  }),
})

export type Input = z.infer<typeof Input>
export type Panel = z.infer<typeof Panel>
export type HistoricalPanel = z.infer<typeof HistoricalPanel>
export type PvChangeOperations = z.infer<typeof PvChangeOperations>
export type Dam = z.infer<typeof Dam>
export type CurrencyRates = z.infer<typeof CurrencyRates>
