/** 按原始绝对值选单位，再四舍五入到一位小数。 */
export function format_count(count: number, unit = ''): string {
  const value = Math.abs(count)
  const sign = count < 0 ? '负 ' : ''
  if (value >= 100_000_000)
    return `${sign}${Math.round(value / 10_000_000) / 10} 亿${unit}`
  if (value >= 10_000)
    return `${sign}${Math.round(value / 1_000) / 10} 万${unit}`
  return `${sign}${Math.round(value * 10) / 10}${unit ? ` ${unit}` : ''}`
}
