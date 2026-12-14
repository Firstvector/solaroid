import { useId, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'

interface InfoPopupProps {
  readonly id?: string
  readonly className?: string
  readonly title: ReactNode
  readonly headingDetail?: ReactNode
  readonly describedBy?: string
  readonly closeLabel: string
  readonly onClose: () => void
  readonly initialFocus?: RefObject<HTMLElement | null>
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>
  readonly children: ReactNode
}

export function InfoPopup({
  id, className, title, headingDetail, describedBy, closeLabel, onClose, initialFocus, onKeyDown, children,
}: InfoPopupProps) {
  const titleId = useId()
  const popupRef = useRef<HTMLElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useLayoutEffect(() => {
    const popup = popupRef.current
    if (!popup) return
    const trigger = document.activeElement
    const firstFocus = initialFocus?.current ?? popup
    firstFocus.focus({ preventScroll: true })

    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      } else if (event.key === 'Tab') {
        const controls = [...popup.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href], summary, [tabindex]',
        )].filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length)
        const active = document.activeElement
        const first = controls[0]
        const last = controls.at(-1)
        if (!first || !popup.contains(active) || active === popup || active === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const next = (event.shiftKey ? last : first) ?? popup
          next.focus()
        }
      }
    }

    window.addEventListener('keydown', handleKeyboard)
    return () => {
      window.removeEventListener('keydown', handleKeyboard)
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [initialFocus])

  const closeButton = (desktop = false) => (
    <button type="button" className={`icon-button${desktop ? ' info-modal-close-top' : ''}`} onClick={onClose} aria-label={closeLabel}>
      <X size={18} aria-hidden="true" />
    </button>
  )

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      onClose()
    }}>
      <section ref={popupRef} id={id} className={`info-modal info-popup modal-card${className ? ` ${className}` : ''}`}
        role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="section-heading modal-heading">
          <div>
            <h2 id={titleId}>{title}</h2>
            {headingDetail}
          </div>
          {closeButton(true)}
        </div>
        <div className="info-modal-body" role="region" aria-labelledby={titleId} tabIndex={0}>{children}</div>
        <div className="info-modal-actions">{closeButton()}</div>
      </section>
    </div>
  )
}
