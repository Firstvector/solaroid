import { describe, expect, it } from 'vitest'
import { calculateFines, isoToKyivTime, joinPeriods, kyivTimeToIso, parseHryvnias, parseUetr, paymentDeadline, type FineRates, type MonthPayment } from './fines'

const rates: FineRates = {
  keyRates: [{ from: '2026-01-01', rate: 15 }],
  keyRatesUntil: '2027-12-31',
  inflation: { '2026-09': 2, '2026-10': 1, '2026-11': -1 },
}

function credit(date: string, hryvnias: number): MonthPayment {
  return { id: date, month: '2026-07', sender: 'DTEK', creditedAt: `${date}T12:00:00+03:00`, amountKop: hryvnias * 100, description: 'x', uetr: 'x' }
}

function july(payments: readonly MonthPayment[], today: string, overrides: Partial<FineRates> = {}) {
  return calculateFines({ month: '2026-07', payments }, 1_000_000, { ...rates, ...overrides }, today)
}

describe('payment deadline', () => {
  it('is the 25th of the next month, or Monday when that is a weekend', () => {
    expect(paymentDeadline('2026-07')).toBe('2026-08-25')
    expect(paymentDeadline('2026-06')).toBe('2026-07-27')
    expect(paymentDeadline('2026-09')).toBe('2026-10-26')
    expect(paymentDeadline('2026-12')).toBe('2027-01-25')
  })
})

describe('fines', () => {
  it('charges nothing through the deadline', () => {
    expect(july([], '2026-08-25')).toMatchObject({ daysLate: 0, totalKop: 0, isPaid: false, outstandingKop: 1_000_000 })
    expect(july([credit('2026-08-25', 10_000)], '2026-12-30')).toMatchObject({ daysLate: 0, totalKop: 0, isPaid: true })
  })

  it('uses the unpaid principal of each day for installments', () => {
    const fines = july([credit('2026-08-28', 6_000), credit('2026-09-02', 4_000)], '2026-12-30')

    expect(fines.periods.map(({ from, to, days, principalKop }) => [from, to, days, principalKop])).toEqual([
      ['2026-08-26', '2026-08-27', 2, 1_000_000],
      ['2026-08-28', '2026-09-01', 5, 400_000],
    ])
    // 10,000 x 3% x 2/365 + 4,000 x 3% x 5/365 = 3.2877
    expect(fines.interestKop).toBe(329)
    // The same balances at 30%.
    expect(fines.penaltyKop).toBe(3288)
    // September's payment falls before the 16th, so its index does not apply.
    expect(fines.inflationKop).toBe(0)
    expect(fines.totalKop).toBe(329 + 3288)
  })

  it('explains each charge only by what changes it', () => {
    const { periods, interestKop, penaltyKop, inflationKop } = calculateFines({ month: '2025-09', payments: [] }, 386_772, {
      keyRates: [
        { from: '2025-10-01', rate: 15.5 }, { from: '2026-01-30', rate: 15 }, { from: '2026-07-31', rate: 15.5 },
        { from: '2026-09-18', rate: 16 }, { from: '2026-10-30', rate: 16.5 },
      ],
      keyRatesUntil: '2026-12-31',
      inflation: {
        '2025-11': 0.4, '2025-12': 0.2, '2026-01': 0.7, '2026-02': 1, '2026-03': 1.7, '2026-04': 1.4, '2026-05': 0.9,
        '2026-06': -0.1, '2026-07': 0.3, '2026-08': 0.1, '2026-09': 2.1, '2026-10': 1.8, '2026-11': 1.3,
      },
    }, '2026-12-31')

    expect(joinPeriods(periods, false).map(({ days }) => days)).toEqual([430])
    expect(joinPeriods(periods, true).map(({ days, keyRate }) => [days, keyRate])).toEqual([[94, 15.5], [182, 15], [49, 15.5], [42, 16], [63, 16.5]])
    expect([interestKop, inflationKop, penaltyKop]).toEqual([13_669, 48_079, 141_103])
  })

  it('dates the payment that settled the month', () => {
    const last = credit('2026-09-02', 4_000)
    expect(july([last, credit('2026-08-28', 6_000), credit('2026-10-05', 100)], '2026-12-30').paidOn).toBe('2026-09-02')
    expect(july([last], '2026-12-30').paidOn).toBeUndefined()
  })

  it('grows daily until paid, then stays fixed', () => {
    const first = july([], '2026-08-26')
    const second = july([], '2026-08-27')
    expect([first.interestKop, second.interestKop]).toEqual([82, 164])
    expect([first.penaltyKop, second.penaltyKop]).toEqual([822, 1644])

    const paid = [credit('2026-08-28', 10_000)]
    expect(july(paid, '2026-09-30')).toEqual(july(paid, '2027-03-30'))
  })

  it('splits periods at a rate change and at a leap year', () => {
    const fines = calculateFines({ month: '2027-11', payments: [] }, 1_000_000, {
      ...rates,
      keyRates: [{ from: '2027-01-01', rate: 15 }, { from: '2027-12-30', rate: 14 }],
      keyRatesUntil: '2028-12-31',
    }, '2028-01-02')

    expect(paymentDeadline('2027-11')).toBe('2027-12-27')
    expect(fines.periods.map(({ days, yearDays, keyRate }) => [days, yearDays, keyRate])).toEqual([
      [2, 365, 15], [2, 365, 14], [2, 366, 14],
    ])
    expect(fines.penaltyKop).toBe(Math.round(1_000_000 * (0.3 * 2 / 365 + 0.28 * 2 / 365 + 0.28 * 2 / 366)))
  })

  it('compounds monthly indices, including deflation', () => {
    const fines = july([], '2026-11-30')
    expect(fines.inflationKop).toBe(Math.round(1_000_000 * (1.02 * 1.01 * 0.99 - 1)))
    expect(fines.pendingInflationMonth).toBeUndefined()
  })

  it('applies the month index before a payment on the 16th but not on the 15th', () => {
    // 15th: 10,000 - 5,000, then x 1.02 x 1.01 on the rest.
    expect(july([credit('2026-09-15', 5_000)], '2026-10-31').inflationKop).toBe(15_100)
    // 16th: 10,000 x 1.02 - 5,000 = 5,200, then x 1.01 = 5,252, less 5,000.
    expect(july([credit('2026-09-16', 5_000)], '2026-10-31').inflationKop).toBe(25_200)
    expect(july([credit('2026-09-16', 10_000)], '2026-12-30').inflationKop).toBe(20_000)
  })

  it('stops at the first unpublished index and says which one', () => {
    const fines = july([], '2026-12-30')
    expect(fines.pendingInflationMonth).toBe('2026-12')
    expect(fines.inflationSteps.map(({ month }) => month)).toEqual(['2026-09', '2026-10', '2026-11'])
    expect(july([], '2026-12-30', { inflation: { '2026-10': 1 } })).toMatchObject({ inflationKop: 0, pendingInflationMonth: '2026-09' })
  })

  it('flags late days without an NBU rate instead of guessing', () => {
    const fines = july([], '2026-08-27', { keyRatesUntil: '2026-08-26' })
    expect(fines.isPenaltyIncomplete).toBe(true)
    expect(fines.penaltyKop).toBe(822)
    expect(fines.interestKop).toBe(164)
  })

  it('reports an excess without a negative balance', () => {
    expect(july([credit('2026-08-20', 10_067)], '2026-12-30')).toMatchObject({ outstandingKop: 0, excessKop: 6_700, isPaid: true, totalKop: 0 })
  })

  it('uses the Kyiv calendar date of the credit', () => {
    const late = { ...credit('2026-08-25', 10_000), creditedAt: '2026-08-25T21:30:00Z' }
    expect(july([late], '2026-12-30').daysLate).toBe(0)
    expect(july([{ ...late, creditedAt: '2026-08-26T21:30:00Z' }], '2026-12-30').daysLate).toBe(1)
  })
})

describe('payment input', () => {
  it('parses hryvnias into exact kopiykas', () => {
    expect(['6 067,72', '6067.7', '10', '0', '1.234', 'abc', '-5'].map(parseHryvnias)).toEqual([606_772, 606_770, 1000, undefined, undefined, undefined, undefined])
  })

  it('normalizes UETR', () => {
    expect(parseUetr(' 97ED4827-7B6F-4491-A06F-B548D5A7512D ')).toBe('97ed4827-7b6f-4491-a06f-b548d5a7512d')
    expect(parseUetr('97ed48277b6f4491a06fb548d5a7512d')).toBe('97ed4827-7b6f-4491-a06f-b548d5a7512d')
    expect(parseUetr('123')).toBeUndefined()
  })

  it('converts Kyiv time with the right seasonal offset', () => {
    expect(kyivTimeToIso('2026-12-30T15:29')).toBe('2026-12-30T15:29:00+02:00')
    expect(kyivTimeToIso('2026-07-30T15:29')).toBe('2026-07-30T15:29:00+03:00')
    expect(isoToKyivTime('2026-12-30T13:29:00Z')).toBe('2026-12-30T15:29')
  })
})
