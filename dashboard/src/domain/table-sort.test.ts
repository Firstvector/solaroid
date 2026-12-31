import { describe, expect, it } from 'vitest'
import { sortRows } from './table-sort'

const rows = [
  { date: new Date('2026-07-01'), fines: 5 },
  { date: new Date('2026-08-01'), fines: undefined },
  { date: new Date('2026-09-01'), fines: 20 },
  { date: new Date('2026-10-01'), fines: 5 },
  { date: new Date('2026-11-01'), fines: undefined },
]
const months = (isDescending: boolean) => sortRows(rows, ({ fines }) => fines, isDescending).map(({ date }) => date.getUTCMonth() + 1)

describe('table sorting', () => {
  it('keeps rows without a value last and equal rows newest first', () => {
    expect(months(true)).toEqual([9, 10, 7, 11, 8])
    expect(months(false)).toEqual([10, 7, 9, 11, 8])
  })

  it('does not change the source rows', () => {
    const source = [...rows]
    months(true)
    expect(rows).toEqual(source)
  })
})
