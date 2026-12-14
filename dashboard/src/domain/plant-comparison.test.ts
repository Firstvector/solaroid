import { describe, expect, it } from 'vitest'
import { normalizeComparisonSelection, sameComparisonPlants, toggleComparisonPlant } from './plant-comparison'

const available = ['alpha', 'beta', 'gamma', 'delta', 'echo', 'foxtrot']

describe('plant comparison selection', () => {
  it('defaults to the first five readable plants, with the current plant first', () => {
    expect(normalizeComparisonSelection(available, 'gamma')).toEqual({
      plantIds: ['gamma', 'alpha', 'beta', 'delta', 'echo'],
      referenceId: 'gamma',
    })
    expect(normalizeComparisonSelection(['alpha', 'beta', 'gamma'], 'gamma').plantIds).toEqual(['gamma', 'alpha', 'beta'])
    expect(normalizeComparisonSelection(['gamma'], 'gamma').plantIds).toEqual(['gamma'])
  })

  it('keeps at most five distinct readable plants and drops a revoked reference', () => {
    const selection = normalizeComparisonSelection(available, 'alpha', {
      plantIds: ['unassigned', 'beta', 'gamma', 'beta', 'delta', 'echo', 'foxtrot', 'alpha'],
      referenceId: 'unassigned',
    })
    expect(selection).toEqual({ plantIds: ['beta', 'gamma', 'delta', 'echo', 'foxtrot'], referenceId: 'beta' })
    expect(toggleComparisonPlant(selection, 'alpha', available, 'alpha')).toEqual(selection)
  })

  it('allows deselecting the current plant and preserves an explicit reference', () => {
    const selection = { plantIds: ['alpha', 'beta', 'gamma'], referenceId: 'gamma' }
    const result = toggleComparisonPlant(selection, 'alpha', available, 'alpha')
    expect(result).toEqual({ plantIds: ['beta', 'gamma'], referenceId: 'gamma' })
    expect(toggleComparisonPlant(result, 'gamma', available, 'alpha')).toEqual(result)
  })

  it('restores the two-plant minimum when too few selected plants are still readable', () => {
    expect(normalizeComparisonSelection(available, 'alpha', { plantIds: ['removed', 'gamma'], referenceId: 'removed' }))
      .toEqual({ plantIds: ['gamma', 'alpha'], referenceId: 'alpha' })
    expect(normalizeComparisonSelection(available, 'alpha', { plantIds: [], referenceId: '' }))
      .toEqual({ plantIds: ['alpha', 'beta'], referenceId: 'alpha' })
  })

  it('compares the full ordered selection to preserve series order', () => {
    expect(sameComparisonPlants(['alpha', 'beta'], ['alpha', 'beta'])).toBe(true)
    expect(sameComparisonPlants(['alpha', 'beta'], ['beta', 'alpha'])).toBe(false)
    expect(sameComparisonPlants(['alpha', 'beta'], ['alpha'])).toBe(false)
  })
})
