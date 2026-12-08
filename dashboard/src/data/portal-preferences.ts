const PLANT_STORAGE_KEY = 'solaroid.portal.plant'

interface AvailablePlant {
  readonly id: string
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

function browserStorage() {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

export function rememberedPortalPlantId(plants: readonly AvailablePlant[], storage: PreferenceStorage | undefined = browserStorage()) {
  try {
    const saved = storage?.getItem(PLANT_STORAGE_KEY)
    if (plants.some((plant) => plant.id === saved)) return saved!
  } catch { /* Storage may be unavailable in embedded or private browsing contexts. */ }
  return plants[0]?.id ?? ''
}

export function rememberPortalPlant(id: string, storage: PreferenceStorage | undefined = browserStorage()) {
  try {
    storage?.setItem(PLANT_STORAGE_KEY, id)
  } catch { /* A preference failure must not prevent opening the dashboard. */ }
}
