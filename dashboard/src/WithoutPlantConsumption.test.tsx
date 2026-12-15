import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { projectConsumptionWithoutPlant } from './domain/formulas'
import { WithoutPlantConsumption } from './WithoutPlantConsumption'

const labels: Readonly<Record<string, string>> = {
  withoutPlantProjection: 'Without plant and inverter', highlightRelatedValue: 'Highlight related values',
  energy: 'Energy', consumed: 'Consumed', losses: 'Losses', inverterLossesRemoved: 'Inverter losses removed',
  projectedConsumption: 'Projected consumption', amountDue: 'Amount due', day: 'Day', night: 'Night', total: 'Total',
}
const totals = projectConsumptionWithoutPlant(15_000, 5_000, 2_000, {
  importDay: 4, importNight: 2, export: 6, exportNight: 0, exportTaxes: [],
})
const render = (lang: 'en' | 'uk') => renderToStaticMarkup(createElement(WithoutPlantConsumption, {
  totals, t: labels, lang, unit: lang === 'uk' ? 'кВт·г' : 'kWh',
  formatEnergy: (value) => value.toFixed(2), formatMoney: (value) => `₴${value.toFixed(2)}`,
}))
const linkedCopies = (markup: string, label: string) =>
  [...markup.matchAll(/<button[^>]*aria-description="([^"]+)"[^>]*>(.*?)<\/button>/g)]
    .filter((match) => match[1] === `${label}. Highlight related values`)
    .map((match) => match[2].replace(/<[^>]+>/g, '').replace(/ (kWh|кВт·г)$/, ''))

describe('consumption without plant and inverter', () => {
  it.each(['en', 'uk'] as const)('links every copy of a value (%s)', (lang) => {
    const markup = render(lang)

    expect(linkedCopies(markup, 'Losses')).toEqual(['2000.00', '2000.00', '2000.00'])
    expect(linkedCopies(markup, 'Consumed')).toEqual(['20000.00', '20000.00'])
    expect(linkedCopies(markup, 'Losses · Day')).toEqual(['1500.00', '1500.00'])
    expect(linkedCopies(markup, 'Projected consumption')).toEqual(['18000.00', '18000.00'])
    expect(linkedCopies(markup, 'Amount due')).toEqual(['₴63000.00', '₴63000.00'])
    expect(linkedCopies(markup, 'Amount due · Day')).toEqual(['₴54000.00', '₴54000.00'])
  })

  it('keeps large energy values in kWh', () => {
    expect(render('en')).not.toContain('MWh')
  })
})
