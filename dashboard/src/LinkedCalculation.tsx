import { createContext, useContext, useReducer, type MouseEvent, type ReactNode } from 'react'
import {
  EMPTY_CALCULATION_LINK_STATE,
  activeCalculationLink,
  calculationLinkReducer,
  type CalculationLinkKey,
} from './calculation-links'

interface CalculationLinkContextValue {
  readonly activeKey: CalculationLinkKey | null
  readonly lockedKey: CalculationLinkKey | null
  readonly highlightLabel: string
  readonly hover: (key: CalculationLinkKey | null) => void
  readonly focus: (key: CalculationLinkKey | null) => void
  readonly toggle: (key: CalculationLinkKey) => void
}

const CalculationLinkContext = createContext<CalculationLinkContextValue | null>(null)

interface CalculationInputRow {
  readonly label: string
  readonly value: ReactNode
  readonly detail?: ReactNode
}

export interface CalculationInputGroup {
  readonly key: string
  readonly title: ReactNode
  readonly rows: readonly CalculationInputRow[]
}

interface CalculationSection {
  readonly key: string
  readonly title?: ReactNode
  readonly content: ReactNode
}

interface LinkedCalculationProps {
  readonly highlightLabel: string
  readonly intro?: ReactNode
  readonly inputs: readonly CalculationInputGroup[]
  readonly sections: readonly CalculationSection[]
}

/** Inputs followed by calculation steps, where every linked copy of a value highlights together. */
export function LinkedCalculation({ highlightLabel, intro, inputs, sections }: LinkedCalculationProps) {
  const [linkState, dispatchLink] = useReducer(calculationLinkReducer, EMPTY_CALCULATION_LINK_STATE)

  const clearActiveLink = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('.linked-calculation-value')) return
    dispatchLink({ type: 'clear' })
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  return (
    <CalculationLinkContext.Provider value={{
      activeKey: activeCalculationLink(linkState),
      lockedKey: linkState.lockedKey,
      highlightLabel,
      hover: (key) => dispatchLink({ type: 'hover', key }),
      focus: (key) => dispatchLink({ type: 'focus', key }),
      toggle: (key) => dispatchLink({ type: 'toggle', key }),
    }}>
      <div className="linked-calculation" onClick={clearActiveLink}>
        {intro}
        <div className="calculation-input-groups">
          {inputs.map(({ key, title, rows }) => (
            <section key={key} className="calculation-input-group">
              <h3>{title}</h3>
              <dl>
                {rows.map((row, index) => (
                  <div key={`${row.label}-${index}`}>
                    <dt>{row.label}</dt>
                    <dd>
                      <span>{row.value}</span>
                      {row.detail ? <small>{row.detail}</small> : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        {sections.map(({ key, title, content }) => (
          <section key={key} className="calculation-section">
            {title ? <h3>{title}</h3> : null}
            {content}
          </section>
        ))}
      </div>
    </CalculationLinkContext.Provider>
  )
}

interface LinkedCalculationValueProps {
  readonly linkKey: CalculationLinkKey
  readonly label: string
  readonly children: ReactNode
}

function LinkedCalculationValue({ linkKey, label, children }: LinkedCalculationValueProps) {
  const context = useContext(CalculationLinkContext)
  if (!context) return <>{children}</>

  const isActive = context.activeKey === linkKey
  const isLocked = context.lockedKey === linkKey

  return (
    <button
      type="button"
      className={`linked-calculation-value${isActive ? ' is-active' : ''}`}
      aria-description={`${label}. ${context.highlightLabel}`}
      aria-pressed={isLocked}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') context.hover(linkKey)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') context.hover(null)
      }}
      onFocus={() => context.focus(linkKey)}
      onBlur={() => context.focus(null)}
      onClick={(event) => {
        event.stopPropagation()
        context.toggle(linkKey)
        if (isLocked) event.currentTarget.blur()
      }}
    >
      {children}
    </button>
  )
}

export function linkedValue(linkKey: CalculationLinkKey, label: string, value: ReactNode) {
  return <LinkedCalculationValue linkKey={linkKey} label={label}>{value}</LinkedCalculationValue>
}

export interface MathInfoRow {
  readonly key?: string
  readonly label: string
  readonly hideLabel?: boolean
  readonly value: ReactNode
}

interface MathInfoProps {
  readonly rows: readonly MathInfoRow[]
  readonly className?: string
}

export function MathInfo({ rows, className }: MathInfoProps) {
  return (
    <dl className={['math-info', className ?? ''].filter(Boolean).join(' ')}>
      {rows.map((row) => (
        <div key={row.key ?? row.label}>
          {row.hideLabel ? null : <dt>{row.label}</dt>}
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

interface CalculationStepsProps {
  readonly rows: readonly MathInfoRow[]
}

export function CalculationSteps({ rows }: CalculationStepsProps) {
  return <MathInfo rows={rows} className="calculation-steps" />
}

export interface StackedValueRow {
  readonly label: string
  readonly value?: ReactNode
  readonly detail?: ReactNode
  readonly tone?: 'day' | 'night'
  readonly wide?: boolean
}

interface StackedValueRowsProps {
  readonly rows: readonly StackedValueRow[]
}

export function CalculationTraceRows({ rows }: StackedValueRowsProps) {
  return (
    <div className="calculation-trace-rows">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`}>
          {row.wide ? (
            <span className="calculation-trace-divider">{row.value ?? row.label}</span>
          ) : (
            <>
              <span className={row.tone ? `calculation-trace-label ${row.tone}` : 'calculation-trace-label'}>
                {row.label}
              </span>
              <span className="calculation-trace-formula">{row.value ?? row.label}</span>
              {row.detail ? <span className="calculation-trace-detail">{row.detail}</span> : null}
            </>
          )}
        </div>
      ))}
    </div>
  )
}

export function StackedValues({ rows }: StackedValueRowsProps) {
  return (
    <span className="stacked-values">
      {rows.map((row, index) => (
        <span key={`${row.label}-${index}`} className={row.wide ? 'stacked-values-wide' : undefined}>
          {row.wide ? (
            <>
              <b aria-hidden="true" />
              <span>{row.value ?? row.label}</span>
            </>
          ) : (
            <>
              <b>{row.label}</b>
              <span className={row.tone ? `stacked-values-${row.tone}` : undefined}>{row.value}</span>
            </>
          )}
        </span>
      ))}
    </span>
  )
}

interface FormulaResultProps {
  readonly children: ReactNode
}

export function FormulaResult({ children }: FormulaResultProps) {
  return <mark className="formula-result">{children}</mark>
}
