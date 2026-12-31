import { useCallback, useEffect, useRef, useState } from 'react'
import { kyivDate } from '../domain/fines'
import { changePayments, loadPayments, type PaymentsAccess, type PaymentsAction } from './payments'

export interface PaymentsState {
  readonly access: PaymentsAccess
  /** Kyiv date the fines are calculated for. Set on every load. */
  readonly today: string
  readonly hasError: boolean
  readonly change: (action: PaymentsAction) => Promise<void>
}

type PaymentsSnapshot = Omit<PaymentsState, 'change'>

const emptySnapshot = (): PaymentsSnapshot => ({ access: { status: 'hidden' }, today: kyivDate(new Date()), hasError: false })

/** Loads payments beside the dashboard data, so a failure here never blocks the dashboard. */
export function usePayments(plantId: string, enabled: boolean, refreshKey: Date): PaymentsState {
  const [snapshot, setSnapshot] = useState<PaymentsSnapshot>(emptySnapshot)
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    const request = ++requestRef.current
    try {
      const access = await loadPayments(plantId)
      if (request === requestRef.current) setSnapshot({ access, today: kyivDate(new Date()), hasError: false })
    } catch {
      if (request === requestRef.current) setSnapshot((current) => ({ ...current, hasError: true }))
    }
  }, [plantId])

  // Private data never outlives its plant.
  useEffect(() => {
    setSnapshot(emptySnapshot())
    return () => { requestRef.current += 1 }
  }, [plantId])

  useEffect(() => {
    if (enabled && plantId) void load()
  }, [enabled, load, plantId, refreshKey])

  const change = useCallback(async (action: PaymentsAction) => {
    await changePayments(plantId, action)
    await load()
  }, [load, plantId])

  return { ...snapshot, change }
}
