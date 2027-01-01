/** Numeric page IDs use decimal digits only. Other route keys need their own parser. */
export function parse_route_id(value: unknown): number | null {
  if (typeof value !== 'string' || ! /^\d+$/.test(value))
    return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}
