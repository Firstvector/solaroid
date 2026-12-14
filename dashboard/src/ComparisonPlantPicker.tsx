import { useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Flag, Search } from 'lucide-react'
import { InfoPopup } from './InfoPopup'
import {
  MAX_COMPARISON_PLANTS,
  MIN_COMPARISON_PLANTS,
  toggleComparisonPlant,
  type PlantComparisonSelection,
} from './domain/plant-comparison'

const copy = {
  en: {
    plants: 'Plants', search: 'Search plants', current: 'current', reference: 'Reference',
    close: 'Close', empty: 'No matching plants',
    setReference: (plant: string) => `Use ${plant} as reference`,
  },
  uk: {
    plants: 'Станції', search: 'Пошук станцій', current: 'поточна', reference: 'База',
    close: 'Закрити', empty: 'Станцій не знайдено',
    setReference: (plant: string) => `Взяти ${plant} за базу`,
  },
} as const

interface ComparisonPlantPickerProps {
  readonly available: readonly string[]
  readonly activeId: string
  readonly selection: PlantComparisonSelection
  readonly lang: 'en' | 'uk'
  readonly disabled: boolean
  readonly onChange: (selection: PlantComparisonSelection) => void
}

export function ComparisonPlantPicker({ available, activeId, selection, lang, disabled, onChange }: ComparisonPlantPickerProps) {
  const t = copy[lang]
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const term = query.trim().toLowerCase()
  const visible = available.filter((plantId) => plantId.toLowerCase().includes(term))
  const count = selection.plantIds.length
  const limit = Math.min(available.length, MAX_COMPARISON_PLANTS)
  const countLabel = `${count} / ${limit}`

  function close() {
    setOpen(false)
    setQuery('')
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const target = event.target
    if (!(target instanceof HTMLInputElement)) return
    const options = [...event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')]
    if (!options.length) return
    const index = options.indexOf(target)
    const next = index === -1
      ? event.key === 'ArrowDown' ? 0 : options.length - 1
      : index + (event.key === 'ArrowDown' ? 1 : -1)
    event.preventDefault()
    if (next < 0) search.current?.focus()
    else options[Math.min(next, options.length - 1)].focus()
  }

  return (
    <div className="comparison-plant-picker">
      <span id="comparison-plants-label">{t.plants}</span>
      <button type="button" className="comparison-picker-trigger" disabled={disabled}
        aria-labelledby="comparison-plants-label comparison-plants-count"
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'comparison-plants-dialog' : undefined}
        onClick={() => setOpen(true)}>
        <span id="comparison-plants-count">{countLabel}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open ? createPortal(
        <InfoPopup id="comparison-plants-dialog"
          title={<>{t.plants} <small className="comparison-picker-count" aria-live="polite">{countLabel}</small></>}
          closeLabel={t.close} onClose={close} initialFocus={search} onKeyDown={navigate}>
          <label className="comparison-picker-search">
            <Search size={16} aria-hidden="true" />
            <input ref={search} type="search" aria-label={t.search} placeholder={t.search}
              value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <ul className="comparison-picker-options" role="list">
            {visible.map((plantId) => {
              const checked = selection.plantIds.includes(plantId)
              const reference = selection.referenceId === plantId
              const referenceLabel = t.setReference(plantId)
              return (
                <li key={plantId}>
                  <label>
                    <input type="checkbox" checked={checked}
                      disabled={checked ? count <= MIN_COMPARISON_PLANTS : count >= limit}
                      onChange={() => onChange(toggleComparisonPlant(selection, plantId, available, activeId))} />
                    <span>
                      {plantId}{plantId === activeId ? <small> ({t.current})</small> : null}
                      {reference ? <small> · {t.reference}</small> : null}
                    </span>
                  </label>
                  {checked ? (
                    <button type="button" className="icon-button comparison-picker-reference"
                      aria-label={referenceLabel} title={referenceLabel} aria-pressed={reference}
                      onClick={() => onChange({ ...selection, referenceId: plantId })}>
                      <Flag size={20} fill={reference ? 'currentColor' : 'none'} aria-hidden="true" />
                    </button>
                  ) : null}
                </li>
              )
            })}
            {!visible.length ? <li className="muted">{t.empty}</li> : null}
          </ul>
        </InfoPopup>,
        document.body,
      ) : null}
    </div>
  )
}
