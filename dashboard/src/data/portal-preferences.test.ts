import { describe, expect, it } from 'vitest'
import { rememberedPortalPlantId, rememberPortalPlant } from './portal-preferences'

function storage() {
  const data = new Map<string, string>()
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
}

describe('portal plant preference', () => {
  const plants = [{ id: 'fixture-a' }, { id: 'fixture-b' }]
  it('restores the selected assigned plant across loads', () => {
    const local = storage()
    expect(rememberedPortalPlantId(plants, local)).toBe('fixture-a')
    rememberPortalPlant('fixture-b', local)
    expect(rememberedPortalPlantId(plants, local)).toBe('fixture-b')
  })

  it('ignores stale or unassigned IDs and handles empty access', () => {
    const local = storage()
    rememberPortalPlant('unassigned', local)
    expect(rememberedPortalPlantId(plants, local)).toBe('fixture-a')
    expect(rememberedPortalPlantId([], local)).toBe('')
  })

  it('does not block selection when browser storage is unavailable', () => {
    const denied = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    expect(rememberedPortalPlantId(plants, denied)).toBe('fixture-a')
    expect(() => rememberPortalPlant('fixture-b', denied)).not.toThrow()
  })
})
