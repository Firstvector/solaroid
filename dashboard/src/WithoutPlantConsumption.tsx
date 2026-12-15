import type { ReactNode } from 'react'
import type { CalculationLinkKey } from './calculation-links'
import type { ConsumptionWithoutPlantProjection } from './domain/formulas'
import {
  CalculationSteps,
  CalculationTraceRows,
  FormulaResult,
  LinkedCalculation,
  linkedValue,
} from './LinkedCalculation'

interface WithoutPlantConsumptionProps {
  readonly totals: ConsumptionWithoutPlantProjection
  readonly t: Readonly<Record<string, string>>
  readonly lang: 'en' | 'uk'
  readonly unit: string
  readonly formatEnergy: (kwh: number) => string
  readonly formatMoney: (amount: number) => string
}

/** Energy stays in kWh throughout, so every linked copy of a value reads the same. */
export function WithoutPlantConsumption({ totals, t, lang, unit, formatEnergy, formatMoney }: WithoutPlantConsumptionProps) {
  const energy = (key: CalculationLinkKey, label: string, value: number) => linkedValue(key, label, formatEnergy(value))
  const energyWithUnit = (key: CalculationLinkKey, label: string, value: number) =>
    linkedValue(key, label, `${formatEnergy(value)} ${unit}`)
  const result = (key: CalculationLinkKey, label: string, value: string): ReactNode =>
    linkedValue(key, label, <FormulaResult>{value}</FormulaResult>)
  const zoned = (label: string, zone: string) => `${label} · ${zone}`

  const losses = <strong>{energyWithUnit('lossesTotal', t.losses, totals.lossesTotal)}</strong>
  const projected = <strong>{energyWithUnit('projectedTotal', t.projectedConsumption, totals.projectedTotal)}</strong>
  const cost = <strong>{linkedValue('projectedTotalCost', t.amountDue, formatMoney(totals.totalCost))}</strong>

  return (
    <section className="info-modal-section">
      <h3>{t.withoutPlantProjection}</h3>
      <LinkedCalculation
        highlightLabel={t.highlightRelatedValue}
        intro={(
          <p>
            {lang === 'uk' ? (
              <>Без станції та інвертора інверторних втрат не було б. Розрахунок віднімає {losses} втрат від споживання пропорційно денній і нічній часткам. Решта {projected} оцінюється за історичними тарифами кожного періоду — за електроенергію довелося б сплатити {cost}.</>
            ) : (
              <>Without the plant and inverter, inverter losses would not exist. This estimate subtracts {losses} of losses from consumption in proportion to the day and night shares. The remaining {projected} is priced with each period's historical tariffs—you would have paid {cost} for electricity.</>
            )}
          </p>
        )}
        inputs={[{
          key: 'energy',
          title: t.energy,
          rows: [
            {
              label: t.consumed,
              value: energyWithUnit('consumedTotal', t.consumed, totals.consumedTotal),
              detail: <>{t.day} {energyWithUnit('consumedDay', zoned(t.consumed, t.day), totals.consumedDay)} · {t.night} {energyWithUnit('consumedNight', zoned(t.consumed, t.night), totals.consumedNight)}</>,
            },
            {
              label: t.inverterLossesRemoved,
              value: energyWithUnit('lossesTotal', t.losses, totals.lossesTotal),
              detail: <>{t.day} {energyWithUnit('lossesDay', zoned(t.losses, t.day), totals.lossesDay)} · {t.night} {energyWithUnit('lossesNight', zoned(t.losses, t.night), totals.lossesNight)}</>,
            },
          ],
        }]}
        sections={[{
          key: 'steps',
          content: (
            <CalculationSteps rows={[
              {
                label: `${t.projectedConsumption} · ${unit}`,
                value: <CalculationTraceRows rows={[
                  {
                    label: t.day,
                    tone: 'day',
                    value: <>{result('projectedDay', zoned(t.projectedConsumption, t.day), formatEnergy(totals.projectedDay))} = {energy('consumedDay', zoned(t.consumed, t.day), totals.consumedDay)} - {energy('lossesDay', zoned(t.losses, t.day), totals.lossesDay)}</>,
                  },
                  {
                    label: t.night,
                    tone: 'night',
                    value: <>{result('projectedNight', zoned(t.projectedConsumption, t.night), formatEnergy(totals.projectedNight))} = {energy('consumedNight', zoned(t.consumed, t.night), totals.consumedNight)} - {energy('lossesNight', zoned(t.losses, t.night), totals.lossesNight)}</>,
                  },
                  {
                    label: t.total,
                    value: <>{result('projectedTotal', t.projectedConsumption, formatEnergy(totals.projectedTotal))} = {energy('consumedTotal', t.consumed, totals.consumedTotal)} - {energy('lossesTotal', t.losses, totals.lossesTotal)}</>,
                  },
                ]} />,
              },
              {
                label: t.amountDue,
                value: <CalculationTraceRows rows={[
                  { label: t.day, tone: 'day', value: result('projectedDayCost', zoned(t.amountDue, t.day), formatMoney(totals.dayCost)) },
                  { label: t.night, tone: 'night', value: result('projectedNightCost', zoned(t.amountDue, t.night), formatMoney(totals.nightCost)) },
                  {
                    label: t.total,
                    value: <>{result('projectedTotalCost', t.amountDue, formatMoney(totals.totalCost))} = {linkedValue('projectedDayCost', zoned(t.amountDue, t.day), formatMoney(totals.dayCost))} + {linkedValue('projectedNightCost', zoned(t.amountDue, t.night), formatMoney(totals.nightCost))}</>,
                  },
                ]} />,
              },
            ]} />
          ),
        }]}
      />
    </section>
  )
}
