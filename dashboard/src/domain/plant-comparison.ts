import { monthKey } from './date-range'
import type { PlantComparison } from './types'

export const MIN_COMPARISON_PLANTS = 2
export const MAX_COMPARISON_PLANTS = 5

export interface PlantComparisonSelection {
  readonly plantIds: readonly string[]
  readonly referenceId: string
}

export function normalizeComparisonSelection(
  available: readonly string[],
  activeId: string,
  draft?: PlantComparisonSelection,
): PlantComparisonSelection {
  const preferred = available.includes(activeId) ? [activeId, ...available] : available
  const requested = draft?.plantIds ?? preferred
  const plantIds = [...new Set(requested.filter((plantId) => available.includes(plantId)))]
    .slice(0, MAX_COMPARISON_PLANTS)
  for (const plantId of preferred) {
    if (plantIds.length >= MIN_COMPARISON_PLANTS) break
    if (!plantIds.includes(plantId)) plantIds.push(plantId)
  }
  const referenceId = draft?.referenceId && plantIds.includes(draft.referenceId)
    ? draft.referenceId
    : plantIds.includes(activeId) ? activeId : plantIds[0] ?? ''

  return { plantIds, referenceId }
}

export function toggleComparisonPlant(
  selection: PlantComparisonSelection,
  plantId: string,
  available: readonly string[],
  activeId: string,
): PlantComparisonSelection {
  const isSelected = selection.plantIds.includes(plantId)
  if (isSelected ? selection.plantIds.length <= MIN_COMPARISON_PLANTS : selection.plantIds.length >= MAX_COMPARISON_PLANTS) {
    return selection
  }
  const plantIds = isSelected
    ? selection.plantIds.filter((selectedId) => selectedId !== plantId)
    : [...selection.plantIds, plantId]

  return normalizeComparisonSelection(available, activeId, { ...selection, plantIds })
}

export function sameComparisonPlants(first: readonly string[], second: readonly string[]) {
  return first.length === second.length && first.every((plantId, index) => plantId === second[index])
}

/** Months and years with energy readings or grid history. */
export function comparisonPeriods(plants: readonly Pick<PlantComparison, 'rows' | 'dailyRows' | 'gridDays'>[]) {
  const gridDates = plants.flatMap(({ gridDays = [] }) => gridDays.map(({ date }) => date))
  return {
    months: new Set([...plants.flatMap(({ dailyRows }) => dailyRows.map((row) => monthKey(row.date))), ...gridDates.map((date) => date.slice(0, 7))]),
    years: new Set([...plants.flatMap(({ rows }) => rows.map((row) => String(row.date.getFullYear()))), ...gridDates.map((date) => date.slice(0, 4))]),
  }
}
