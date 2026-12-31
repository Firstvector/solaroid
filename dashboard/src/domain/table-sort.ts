interface Dated {
  readonly date: Date
}

/** Returns a sorted copy. Rows without a value stay last in both directions, and equal rows stay newest first. */
export function sortRows<Row extends Dated>(
  rows: readonly Row[],
  value: (row: Row) => number | undefined,
  isDescending: boolean,
): readonly Row[] {
  return [...rows].sort((first, second) => {
    const left = value(first)
    const right = value(second)
    const newestFirst = second.date.getTime() - first.date.getTime()

    if (left === undefined || right === undefined) {
      return Number(left === undefined) - Number(right === undefined) || newestFirst
    }
    return (isDescending ? right - left : left - right) || newestFirst
  })
}
