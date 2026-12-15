export function formatGridDuration(
  ms: number | undefined,
  lang: 'en' | 'uk',
  precision: 'minute' | 'second' = 'second',
) {
  if (ms === undefined) return '—'

  const units = lang === 'uk' ? ['год', 'хв', 'с'] : ['h', 'm', 's']
  if (ms === 0) return `0\u00a0${units[1]}`

  const seconds = precision === 'minute' && ms >= 60_000
    ? Math.round(ms / 60_000) * 60
    : Math.floor(ms / 1000)
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  return parts.map((value, index) => value ? `${value}\u00a0${units[index]}` : '').filter(Boolean).join(' ')
    || `<1\u00a0${units[2]}`
}

export function formatGridShare(percent: number | undefined, digits: 0 | 2 = 2) {
  if (percent === undefined) return '—'
  const smallest = digits ? 0.01 : 1
  return percent > 0 && percent < smallest ? `<${smallest}%`
    : `${percent.toLocaleString('en-US', { maximumFractionDigits: digits })}%`
}
