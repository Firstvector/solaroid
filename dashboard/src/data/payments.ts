import type { FineRates, KeyRate, MonthPayment, PaymentMonth } from '../domain/fines'
import { currentApiAccess } from './supabase'

export interface PaymentsData extends FineRates {
  readonly keyRates: readonly KeyRate[]
  readonly months: readonly PaymentMonth[]
  /** Only the plant's Home Assistant token edits payments. The portal is read-only. */
  readonly canEdit: boolean
}

export type PaymentsAccess =
  /** No access, no commercial date, or a backend without payments. */
  | { readonly status: 'hidden' }
  | { readonly status: 'ready'; readonly data: PaymentsData }

export type PaymentsAction =
  | { readonly action: 'save'; readonly payment: MonthPayment }
  | { readonly action: 'delete'; readonly id: string }

interface PaymentsResponse {
  readonly ok?: boolean
  readonly message?: string
  readonly payments?: PaymentsData
}

export class PaymentsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request(plantId: string, body?: PaymentsAction) {
  const { url: api, token } = currentApiAccess()
  const url = new URL(api)
  url.searchParams.set('plant', plantId)
  url.searchParams.set('payments', '1')

  const response = await fetch(url, {
    cache: 'no-store',
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await response.json().catch(() => ({})) as PaymentsResponse
  return { status: response.status, ok: response.ok && data.ok === true, data }
}

export async function loadPayments(plantId: string): Promise<PaymentsAccess> {
  const response = await request(plantId)
  if (response.status === 401 || response.status === 403 || response.status === 404) return { status: 'hidden' }
  // Older backends answer successfully without the payments field.
  if (response.status < 400 && !response.data.payments) return { status: 'hidden' }
  if (!response.ok || !response.data.payments) {
    throw new PaymentsError(response.data.message ?? 'Payments request failed', response.status)
  }
  return { status: 'ready', data: response.data.payments }
}

export async function changePayments(plantId: string, action: PaymentsAction): Promise<void> {
  const response = await request(plantId, action)
  if (!response.ok) throw new PaymentsError(response.data.message ?? 'Payments request failed', response.status)
}
