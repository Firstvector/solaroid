import { useState, type FormEvent, type ReactNode } from 'react'
import { Check, ChevronRight, Pencil, Plus } from 'lucide-react'
import { PaymentsError } from './data/payments'
import type { PaymentsState } from './data/use-payments'
import {
  isoToKyivTime, joinPeriods, kyivDate, kyivTimeToIso, parseHryvnias, parseUetr,
  type MonthFines, type MonthPayment, type PaymentMonth,
} from './domain/fines'

type Lang = 'en' | 'uk'
type Prompt = 'discard' | 'excess' | 'delete'

const DEFAULT_SENDER = 'ТОВ "ДНІПРОВСЬКІ ЕНЕРГЕТИЧНІ ПОСЛУГИ"'

const copy = {
  en: {
    payments: 'Payments', record: 'Record payment', edit: 'Edit payment',
    due: 'Amount due', received: 'Received', outstanding: 'Outstanding',
    excess: 'Unexplained difference', creditedAt: 'Credited at (Kyiv time)', amount: 'Amount credited', sender: 'From',
    description: 'Description', uetr: 'UETR', save: 'Save', delete: 'Delete', keep: 'Keep editing', discard: 'Discard',
    correct: 'Correct it', saveFull: 'Save full amount', cancel: 'Cancel',
    discardPrompt: 'Discard the entered data?', deletePrompt: 'Delete this payment? It cannot be restored.',
    excessPrompt: (outstanding: string, credit: string, difference: string) =>
      `The payment is larger than the balance. Outstanding ${outstanding}, credited ${credit}, difference ${difference}. The difference will be shown separately.`,
    futureDate: 'The credit time is in the future.', earlyDate: 'The payment cannot arrive before the month ends.',
    duplicate: (month: string) => `A payment with this UETR is already recorded for ${month}.`,
    duplicateUnknown: 'A payment with this UETR is already recorded.',
    failed: 'Could not save. Your entries are still here, try again.', loadFailed: 'Could not load payments.',
    view: 'Payment',
    paid: 'Paid', fines: 'Fines', noFines: 'No fines',
    deadline: 'Payment deadline', daysLate: 'Days late', interest: '3% annual interest', inflation: 'Inflation losses',
    penalty: 'Penalty (twice the NBU rate)', total: 'Total', days: 'd',
    pending: (month: string) => `The index for ${month} is not published yet.`,
    rateMissing: 'NBU rates are missing for some days, so the penalty is incomplete.',
    note: 'These are estimates. The penalty needs a written demand and may be suspended during martial law.',
  },
  uk: {
    payments: 'Оплати', record: 'Записати оплату', edit: 'Змінити оплату',
    due: 'Сума до оплати', received: 'Отримано', outstanding: 'Залишок',
    excess: 'Непояснена різниця', creditedAt: 'Зараховано (час у Києві)', amount: 'Зарахована сума', sender: 'Від кого',
    description: 'Призначення', uetr: 'UETR', save: 'Зберегти', delete: 'Видалити', keep: 'Продовжити', discard: 'Не зберігати',
    correct: 'Виправити', saveFull: 'Зберегти всю суму', cancel: 'Скасувати',
    discardPrompt: 'Закрити без збереження введених даних?', deletePrompt: 'Видалити цю оплату? Відновити її не можна.',
    excessPrompt: (outstanding: string, credit: string, difference: string) =>
      `Оплата більша за залишок. Залишок ${outstanding}, зараховано ${credit}, різниця ${difference}. Різницю буде показано окремо.`,
    futureDate: 'Час зарахування ще не настав.', earlyDate: 'Оплата не може надійти до кінця місяця.',
    duplicate: (month: string) => `Оплату з цим UETR уже записано: ${month}`,
    duplicateUnknown: 'Оплату з цим UETR уже записано.',
    failed: 'Не вдалося зберегти. Введені дані залишилися, спробуйте ще раз.', loadFailed: 'Не вдалося завантажити оплати.',
    view: 'Оплата',
    paid: 'Оплачено', fines: 'Штрафи', noFines: 'Без штрафів',
    deadline: 'Оплатити до', daysLate: 'Днів прострочення', interest: '3% річних', inflation: 'Інфляційні втрати',
    penalty: 'Пеня (подвійна ставка НБУ)', total: 'Разом', days: 'дн.',
    pending: (month: string) => `Індекс за ${month} ще не опубліковано.`,
    rateMissing: 'Для частини днів немає ставки НБУ, тому пеня неповна.',
    note: 'Це орієнтовні суми. Для пені потрібна письмова вимога, а під час воєнного стану її нарахування може бути зупинено.',
  },
} as const

const CIVIL_CODE_URL = 'https://zakon.rada.gov.ua/laws/show/435-15'
const SUSPENSION_URL = 'https://zakon.rada.gov.ua/laws/show/v0332874-22#n110'
const INFLATION_RULING_URL = 'https://supreme.court.gov.ua/supreme/pro_sud/rishennya_obedn_palati_kgs_vs/2020_11_20_910_13071_19'
const KEY_RATE_URL = 'https://bank.gov.ua/ua/monetary/archive-rish'

interface FineExplanation {
  readonly title: string
  readonly text: string
  readonly formula?: string
  readonly links: readonly (readonly [label: string, url: string])[]
}

const finesInfo: Record<Lang, { readonly intro: string; readonly sections: readonly FineExplanation[] }> = {
  en: {
    intro: 'What DTEK may owe you for paying late: three separate charges added together. They are calculated on the unpaid part of the month’s amount due, up to the payment date or today.',
    sections: [
      {
        title: 'When a payment is late',
        text: 'Under the green tariff agreement, payment is due by the 25th of the next month. If that is a weekend, by Monday. Fines start the day after.',
        links: [['Civil Code, Article 254(5)', `${CIVIL_CODE_URL}#n1408`]],
      },
      {
        title: '3% annual interest', text: 'Charged for every late day.', formula: '= unpaid amount × 3% × days late / days in the year',
        links: [['Civil Code, Article 625(2)', `${CIVIL_CODE_URL}#n3109`]],
      },
      {
        title: 'Inflation losses',
        text: 'Monthly consumer price changes are multiplied together, starting with the month after the deadline. The month of a payment counts only if the money arrived after the 15th.',
        formula: '= unpaid amount × (index 1 × index 2 × … − 1)',
        links: [['Civil Code, Article 625(2)', `${CIVIL_CODE_URL}#n3109`], ['Supreme Court, case 910/13071/19', INFLATION_RULING_URL]],
      },
      {
        title: 'Penalty', text: 'Uses the NBU rate in effect on each late day, so a rate change starts a new line.',
        formula: '= unpaid amount × 2 × NBU rate × days late / days in the year',
        links: [['Civil Code, Article 549(3)', `${CIVIL_CODE_URL}#n7027`], ['NBU rate history', KEY_RATE_URL]],
      },
      {
        title: 'Keep in mind',
        text: 'These are estimates, not a court decision. All three are paid on demand. Penalties under electricity market contracts are suspended during martial law, which may apply to yours.',
        links: [['NEURC Resolution 332, item 12', SUSPENSION_URL]],
      },
    ],
  },
  uk: {
    intro: 'Скільки ДТЕК може бути винен вам за прострочення: три окремі нарахування разом. Їх рахують на неоплачену частину суми за місяць до дня оплати або до сьогодні.',
    sections: [
      {
        title: 'Коли оплата прострочена',
        text: 'За договором про зелений тариф оплатити треба до 25 числа наступного місяця включно. Якщо це вихідний, то до понеділка. Штрафи починаються з наступного дня.',
        links: [['Цивільний кодекс, ст. 254, ч. 5', `${CIVIL_CODE_URL}#n1408`]],
      },
      {
        title: '3% річних', text: 'Нараховуються за кожен день прострочення.', formula: '= неоплачена сума × 3% × дні прострочення / дні в році',
        links: [['Цивільний кодекс, ст. 625, ч. 2', `${CIVIL_CODE_URL}#n3109`]],
      },
      {
        title: 'Інфляційні втрати',
        text: 'Місячні індекси споживчих цін перемножуються, починаючи з місяця після граничного строку. Місяць оплати враховується, лише якщо гроші надійшли після 15 числа.',
        formula: '= неоплачена сума × (індекс 1 × індекс 2 × … − 1)',
        links: [['Цивільний кодекс, ст. 625, ч. 2', `${CIVIL_CODE_URL}#n3109`], ['Верховний Суд, справа 910/13071/19', INFLATION_RULING_URL]],
      },
      {
        title: 'Пеня', text: 'Береться ставка НБУ, що діяла в кожен день прострочення, тому зміна ставки починає новий рядок.',
        formula: '= неоплачена сума × 2 × ставка НБУ × дні прострочення / дні в році',
        links: [['Цивільний кодекс, ст. 549, ч. 3', `${CIVIL_CODE_URL}#n7027`], ['Історія ставки НБУ', KEY_RATE_URL]],
      },
      {
        title: 'Зверніть увагу',
        text: 'Це орієнтовні суми, а не рішення суду. Усі три нарахування сплачуються на вимогу. Штрафні санкції за договорами на ринку електроенергії зупинено на час воєнного стану, і це може стосуватися вашого договору.',
        links: [['Постанова НКРЕКП № 332, пп. 12', SUSPENSION_URL]],
      },
    ],
  },
}

type PaymentsCopy = (typeof copy)[Lang]

function formatKop(amountKop: number, lang: Lang) {
  return new Intl.NumberFormat(lang === 'uk' ? 'uk-UA' : 'en-US', {
    style: 'currency', currency: 'UAH', currencyDisplay: 'narrowSymbol',
  }).format(amountKop / 100)
}

function formatDate(date: string, lang: Lang) {
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-US', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`))
}

function formatMonth(month: string, lang: Lang) {
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-US', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${month}-01T00:00:00Z`))
}

function editableAmount(amountKop?: number) {
  return amountKop === undefined ? '' : (amountKop / 100).toFixed(2)
}

export function paymentCopy(lang: Lang): PaymentsCopy {
  return copy[lang]
}

export function PaidMark({ lang }: { readonly lang: Lang }) {
  return (
    <span className="paid-mark" role="img" aria-label={copy[lang].paid} title={copy[lang].paid}>
      <Check size={14} aria-hidden="true" />
    </span>
  )
}

export function RecordPaymentButton({ lang, onClick }: { readonly lang: Lang; readonly onClick: () => void }) {
  return (
    <button type="button" className="document-action-button" onClick={onClick}>
      <Plus size={14} aria-hidden="true" />
      <span>{copy[lang].record}</span>
    </button>
  )
}

interface PaymentsSectionProps {
  readonly state: PaymentsState
  readonly payments: readonly MonthPayment[]
  /** Missing until the month's act provides the amount due. */
  readonly fines?: MonthFines
  readonly lang: Lang
  readonly onEditPayment: (payment: MonthPayment) => void
}

export function PaymentsSection({ state, payments, fines, lang, onEditPayment }: PaymentsSectionProps) {
  const c = copy[lang]
  const { access } = state

  if (access.status === 'hidden') return state.hasError ? <p className="document-error">{c.loadFailed}</p> : null

  const { canEdit } = access.data
  if (!fines && !payments.length) return null

  const receivedKop = payments.reduce((sum, { amountKop }) => sum + amountKop, 0)

  return (
    <section className="payments-section">
      <h3>{c.payments}</h3>
      {state.hasError ? <p className="document-error">{c.loadFailed}</p> : null}
      <dl className="info-list">
        {fines ? <div><dt>{c.due}</dt><dd>{formatKop(fines.dueKop, lang)}</dd></div> : null}
        <div><dt>{c.received}</dt><dd>{formatKop(receivedKop, lang)}</dd></div>
        {fines ? <div><dt>{c.outstanding}</dt><dd>{formatKop(fines.outstandingKop, lang)}</dd></div> : null}
        {fines?.excessKop ? <div><dt>{c.excess}</dt><dd>{formatKop(fines.excessKop, lang)}</dd></div> : null}
      </dl>
      {payments.length ? (
        <ul className="payments-list">
          {[...payments].sort((first, second) => Date.parse(first.creditedAt) - Date.parse(second.creditedAt)).map((payment) => (
            <li key={payment.id}>
              <button type="button" onClick={() => onEditPayment(payment)}
                aria-label={`${canEdit ? c.edit : c.view}: ${formatDate(kyivDate(payment.creditedAt), lang)}, ${formatKop(payment.amountKop, lang)}`}>
                <span>{formatDate(kyivDate(payment.creditedAt), lang)}</span>
                <strong>{formatKop(payment.amountKop, lang)}</strong>
                {canEdit ? <Pencil size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

function Field({ label, hint, error, children }: {
  readonly label: string
  readonly hint?: string
  readonly error?: string
  readonly children: ReactNode
}) {
  return (
    <label className={`what-if-field${error ? ' is-invalid' : ''}`}>
      <span className="what-if-field-heading">
        <strong>{label}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
      <span className="what-if-input-wrap">{children}</span>
      {error ? <small className="document-error" role="alert">{error}</small> : null}
    </label>
  )
}

interface PaymentEditorProps {
  /** The payment to correct. A new one when missing. */
  readonly payment?: MonthPayment
  readonly month: string
  /** Every month with payments, for the balance and the duplicate check. */
  readonly months: readonly PaymentMonth[]
  /** Net amount from the supplier's act. */
  readonly dueKop?: number
  readonly lang: Lang
  readonly change: PaymentsState['change']
  readonly isLeaving: boolean
  readonly onDirtyChange: (isDirty: boolean) => void
  readonly onStay: () => void
  readonly onLeave: () => void
  readonly onDone: () => void
}

export function PaymentEditor({
  payment, month, months, dueKop, lang, change, isLeaving, onDirtyChange, onStay, onLeave, onDone,
}: PaymentEditorProps) {
  const c = copy[lang]
  const [id] = useState(() => payment?.id ?? crypto.randomUUID())
  const receivedElsewhere = months
    .flatMap(({ payments }) => payments)
    .reduce((sum, other) => other.month === month && other.id !== id ? sum + other.amountKop : sum, 0)
  const outstandingKop = dueKop === undefined ? undefined : Math.max(0, dueKop - receivedElsewhere)
  const [creditedAt, setCreditedAt] = useState(() => payment ? isoToKyivTime(payment.creditedAt) : '')
  // A new payment usually settles the whole balance.
  const [amount, setAmount] = useState(() => editableAmount(payment?.amountKop ?? (outstandingKop || undefined)))
  const [sender, setSender] = useState(payment?.sender ?? DEFAULT_SENDER)
  const [description, setDescription] = useState(payment?.description ?? '')
  const [uetr, setUetr] = useState(payment?.uetr ?? '')
  const [prompt, setPrompt] = useState<Prompt>()
  const [error, setError] = useState('')
  const [isBusy, setBusy] = useState(false)

  const amountKop = parseHryvnias(amount)
  const reference = parseUetr(uetr)
  const creditedIso = kyivTimeToIso(creditedAt)
  const isFuture = creditedIso !== undefined && Date.parse(creditedIso) > Date.now()
  const isEarly = creditedIso !== undefined && kyivDate(creditedIso).slice(0, 7) <= month
  const duplicate = months.flatMap(({ payments }) => payments).find((other) => other.uetr === reference && other.id !== id)
  const isComplete = creditedIso !== undefined && !isFuture && !isEarly && amountKop !== undefined && reference !== undefined
    && sender.trim() !== '' && description.trim() !== ''
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value)
    setError('')
    setPrompt(undefined)
    onDirtyChange(true)
  }

  const excessKop = outstandingKop === undefined ? 0 : Math.max(0, (amountKop ?? 0) - outstandingKop)

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await work()
      onDirtyChange(false)
      onDone()
    } catch (cause) {
      setPrompt(undefined)
      setError(cause instanceof PaymentsError && cause.status === 422 && cause.message === 'Duplicate UETR'
        ? c.duplicateUnknown
        : c.failed)
      setBusy(false)
    }
  }

  const save = () => run(async () => {
    if (!creditedIso || amountKop === undefined || !reference) return
    await change({
      action: 'save',
      payment: { id, month, sender: sender.trim(), creditedAt: creditedIso, amountKop, description: description.trim(), uetr: reference },
    })
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!isComplete || isBusy) return
    // A duplicate is an error, so it is checked before offering to save an excess.
    if (duplicate) {
      setError(c.duplicate(formatMonth(duplicate.month, lang)))
      return
    }
    if (excessKop > 0 && prompt !== 'excess') {
      setPrompt('excess')
      return
    }
    void save()
  }

  const activePrompt = isLeaving ? 'discard' : prompt
  const promptText = activePrompt === 'discard'
    ? c.discardPrompt
    : activePrompt === 'delete'
      ? c.deletePrompt
      : c.excessPrompt(formatKop(outstandingKop ?? 0, lang), formatKop(amountKop ?? 0, lang), formatKop(excessKop, lang))

  return (
    <form className="payments-form" onSubmit={submit}>
      <div className="what-if-fields">
        <Field label={c.creditedAt} error={isFuture ? c.futureDate : isEarly ? c.earlyDate : undefined}>
          <input type="datetime-local" required value={creditedAt} onChange={(event) => edit(setCreditedAt)(event.target.value)} />
        </Field>
        <Field label={c.amount} error={amount && amountKop === undefined ? '0.00' : undefined}>
          <input type="text" inputMode="decimal" autoComplete="off" required value={amount} onChange={(event) => edit(setAmount)(event.target.value)} />
          <span>₴</span>
        </Field>
        <Field label={c.sender}>
          <input type="text" autoComplete="off" required maxLength={200} value={sender} onChange={(event) => edit(setSender)(event.target.value)} />
        </Field>
        <Field label={c.description}>
          <input type="text" autoComplete="off" required maxLength={500} value={description} onChange={(event) => edit(setDescription)(event.target.value)} />
        </Field>
        <Field label={c.uetr} error={uetr && !reference ? 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' : undefined}>
          <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} required value={uetr} onChange={(event) => edit(setUetr)(event.target.value)} />
        </Field>
      </div>
      {error ? <p className="document-error" role="alert">{error}</p> : null}
      {activePrompt ? <p className="payments-prompt" role="alert">{promptText}</p> : null}
      <div className="what-if-actions">
        {activePrompt === 'discard' ? (
          <>
            <button type="button" className="ghost-button" onClick={onLeave}>{c.discard}</button>
            <button type="button" className="primary-button" onClick={onStay}>{c.keep}</button>
          </>
        ) : activePrompt === 'delete' ? (
          <>
            <button type="button" className="ghost-button" disabled={isBusy} onClick={() => setPrompt(undefined)}>{c.cancel}</button>
            <button type="button" className="primary-button" disabled={isBusy}
              onClick={() => void run(() => change({ action: 'delete', id }))}>{c.delete}</button>
          </>
        ) : activePrompt === 'excess' ? (
          <>
            <button type="button" className="ghost-button" disabled={isBusy} onClick={() => setPrompt(undefined)}>{c.correct}</button>
            <button type="submit" className="primary-button" disabled={isBusy}>{c.saveFull}</button>
          </>
        ) : (
          <>
            {payment ? <button type="button" className="ghost-button" disabled={isBusy} onClick={() => setPrompt('delete')}>{c.delete}</button> : <span />}
            <button type="submit" className="primary-button" disabled={!isComplete || isBusy}>{c.save}</button>
          </>
        )}
      </div>
    </form>
  )
}

export function PaymentDetails({ payment, lang }: { readonly payment: MonthPayment; readonly lang: Lang }) {
  const c = copy[lang]
  const creditedAt = new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-US', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Kyiv',
  }).format(new Date(payment.creditedAt))

  return (
    <dl className="info-list payment-details">
      <div><dt>{c.creditedAt}</dt><dd>{creditedAt}</dd></div>
      <div><dt>{c.amount}</dt><dd>{formatKop(payment.amountKop, lang)}</dd></div>
      <div><dt>{c.sender}</dt><dd>{payment.sender}</dd></div>
      <div><dt>{c.description}</dt><dd>{payment.description}</dd></div>
      <div><dt>{c.uetr}</dt><dd>{payment.uetr}</dd></div>
    </dl>
  )
}

export function FinesInfo({ lang }: { readonly lang: Lang }) {
  const { intro, sections } = finesInfo[lang]

  return (
    <div className="info-stack">
      <section className="info-modal-section"><p>{intro}</p></section>
      {sections.map(({ title, text, formula, links }) => (
        <section key={title} className="info-modal-section">
          <h3>{title}</h3>
          <p>{text}</p>
          {formula ? <p><strong>{formula}</strong></p> : null}
          <ul className="fines-links">
            {links.map(([label, url]) => (
              <li key={url}><a href={url} target="_blank" rel="noreferrer">{label}</a></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function FinesDetails({ fines, lang, convertedTotal }: {
  readonly fines: MonthFines
  readonly lang: Lang
  /** The total in the dashboard currency, when that is not UAH. */
  readonly convertedTotal?: string
}) {
  const c = copy[lang]
  const locale = lang === 'uk' ? 'uk-UA' : 'en-US'
  const percent = (value: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}%`
  const interest = joinPeriods(fines.periods, false).map(({ from, principalKop, days, yearDays }) =>
    [from, `${formatKop(principalKop, lang)} × 3% × ${days} ${c.days} / ${yearDays}`] as const)
  const penalty = joinPeriods(fines.periods, true).filter(({ keyRate }) => keyRate !== undefined).map(({ from, principalKop, days, yearDays, keyRate }) =>
    [from, `${formatKop(principalKop, lang)} × 2 × ${percent(keyRate ?? 0)} × ${days} ${c.days} / ${yearDays}`] as const)
  const inflation = fines.inflationSteps.map(({ month, change }) =>
    [month, `${formatMonth(month, lang)}: ${change > 0 ? '+' : ''}${percent(change)}`] as const)

  return (
    <div className="fines-details">
      <dl className="info-list">
        <div><dt>{c.deadline}</dt><dd>{formatDate(fines.deadline, lang)}</dd></div>
        <div><dt>{c.daysLate}</dt><dd>{fines.daysLate}{fines.paidOn ? ` (${formatDate(fines.paidOn, lang)})` : null}</dd></div>
        <FineRow label={c.interest} amount={formatKop(fines.interestKop, lang)} steps={interest} />
        <FineRow label={c.inflation} amount={formatKop(fines.inflationKop, lang)} steps={inflation}
          note={fines.pendingInflationMonth ? c.pending(formatMonth(fines.pendingInflationMonth, lang)) : undefined} />
        <FineRow label={c.penalty} amount={formatKop(fines.penaltyKop, lang)} steps={penalty}
          note={fines.isPenaltyIncomplete ? c.rateMissing : undefined} />
        <div className="fines-total"><dt>{c.total}</dt><dd>{formatKop(fines.totalKop, lang)}{convertedTotal ? ` (${convertedTotal})` : null}</dd></div>
      </dl>
      <p className="payments-note">{c.note}</p>
    </div>
  )
}

function FineRow({ label, amount, steps, note }: {
  readonly label: string
  readonly amount: string
  readonly steps: readonly (readonly [key: string, text: string])[]
  readonly note?: string
}) {
  return (
    <div>
      <dt>
        {label}
        {steps.map(([key, text]) => <small key={key}>{text}</small>)}
        {note ? <small className="fines-pending">{note}</small> : null}
      </dt>
      <dd>{amount}</dd>
    </div>
  )
}
