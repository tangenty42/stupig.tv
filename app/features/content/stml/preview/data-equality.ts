/** Compare plain catalog or projection values, preserving array order. */
export function same_preview_data(left: unknown, right: unknown): boolean {
  if (left === right)
    return true
  if (! left || ! right || typeof left !== 'object' || typeof right !== 'object')
    return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => same_preview_data(item, right[index]))
  }

  const left_fields = left as Record<string, unknown>
  const right_fields = right as Record<string, unknown>
  const keys = Object.keys(left_fields)
  return keys.length === Object.keys(right_fields).length && keys.every(key =>
    Object.hasOwn(right_fields, key) && same_preview_data(left_fields[key], right_fields[key]))
}
