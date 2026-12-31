import { useCallback, useEffect, useRef, useState } from 'react'
import { kyivDate, type IncludedPayments, type PaymentsAccess } from '../domain/fines'
import { changePayments, loadPayments, type PaymentsAction } from './payments'

export interface PaymentsState {
  readonly access: PaymentsAccess
  /** Kyiv date the fines are calculated for. Set on every load. */
  readonly today: string
  readonly hasError: boolean
  /** True until the first load for the plant ends. */
  readonly isLoading: boolean
  readonly change: (action: PaymentsAction) => Promise<void>
}

interface PaymentsSnapshot extends Omit<PaymentsState, 'change' | 'isLoading'> {
  readonly isLoaded: boolean
}

const emptySnapshot = (): PaymentsSnapshot => ({ access: { status: 'hidden' }, today: kyivDate(new Date()), hasError: false, isLoaded: false })

interface PaymentsSource {
  readonly plantId: string
  readonly included?: IncludedPayments
  /** False when payments have to be loaded separately. */
  readonly isUsed: boolean
}

/**
 * Uses the payments that arrived with the dashboard data. When the backend left them out, loads them separately,
 * so a failure here never blocks the dashboard.
 */
export function usePayments(plantId: string, enabled: boolean, refreshKey: Date, included?: IncludedPayments): PaymentsState {
  const [snapshot, setSnapshot] = useState<PaymentsSnapshot>(emptySnapshot)
  const [source, setSource] = useState<PaymentsSource>({ plantId, isUsed: false })
  const [changedAt, setChangedAt] = useState(0)
  const requestRef = useRef(0)

  // Adjusted while rendering, so the table never appears without payments that are already here.
  if (source.plantId !== plantId || source.included !== included) {
    // A response requested before the last change may not contain it.
    const isUsed = included !== undefined && included.requestedAt > changedAt
    setSource({ plantId, included, isUsed })
    if (isUsed) setSnapshot({ access: included.access, today: kyivDate(new Date()), hasError: false, isLoaded: true })
    // Private data never outlives its plant.
    else if (source.plantId !== plantId) setSnapshot(emptySnapshot())
  }

  const load = useCallback(async () => {
    const request = ++requestRef.current
    try {
      const access = await loadPayments(plantId)
      if (request === requestRef.current) setSnapshot({ access, today: kyivDate(new Date()), hasError: false, isLoaded: true })
    } catch {
      if (request === requestRef.current) setSnapshot((current) => ({ ...current, hasError: true, isLoaded: true }))
    }
  }, [plantId])

  // A response still on its way is older than the source that replaced it.
  useEffect(() => () => { requestRef.current += 1 }, [source])

  useEffect(() => {
    if (enabled && plantId && !source.isUsed) void load()
  }, [enabled, load, plantId, refreshKey, source])

  const change = useCallback(async (action: PaymentsAction) => {
    await changePayments(plantId, action)
    setChangedAt(Date.now())
    await load()
  }, [load, plantId])

  const { isLoaded, ...state } = snapshot
  return { ...state, isLoading: enabled && !isLoaded, change }
}
