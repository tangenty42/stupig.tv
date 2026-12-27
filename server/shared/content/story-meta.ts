export type ContentEventPrecision = 'day' | 'month'

/** Rating tiers from lowest to highest; stored as `#`-prefixed labels. */
export const content_rating_tiers = ['拉完了', 'NPC', '人上人', '顶级', '夯'] as const
export type ContentRatingTier = typeof content_rating_tiers[number]
export const unrated_content_rating = '难评' as const
export type ContentRating = ContentRatingTier | typeof unrated_content_rating
export type ContentRatingInput = ContentRatingTier | string | string[] | null

/** The front matter label that encodes a rating tier, e.g. '#夯'. */
export function rating_label(tier: ContentRatingTier) {
  return `#${tier}`
}

/** Hidden `#`-label that keeps a story at the top of the list. */
export const pinned_label = '#置顶'

/** Whether the labels array carries the `#置顶` pin tag. */
export function story_pinned(labels: string[]) {
  return labels.includes(pinned_label)
}

/** Resolve a tier name, rating label, or labels array; returns `难评` when unrated. */
export function story_rating(value: ContentRatingInput): ContentRating {
  if (Array.isArray(value)) {
    // Scan from the end so the LAST rating # label wins when several are
    // present (earlier ones are ignored).
    for (let index = value.length - 1; index >= 0; index --) {
      const label = value[index]!
      if (! label.startsWith('#'))
        continue
      const tier = content_rating_tiers.find(item => item === label.slice(1))
      if (tier)
        return tier
    }
    return unrated_content_rating
  }
  const tier = value?.startsWith('#') ? value.slice(1) : value
  return content_rating_tiers.find(item => item === tier) ?? unrated_content_rating
}

/** Rank for sorting (0 when unrated); higher is better. */
export function story_rating_rank(value: ContentRatingInput) {
  const tier = story_rating(value)
  return tier === unrated_content_rating ? 0 : content_rating_tiers.indexOf(tier) + 1
}

function padded_number(value: number) {
  return String(value).padStart(2, '0')
}

function day_string(year: number, month: number, day: number) {
  return `${month_string(year, month)}-${padded_number(day)}`
}

function month_string(year: number, month: number) {
  return `${String(year).padStart(4, '0')}-${padded_number(month)}`
}

export function expand_day_range(start: string, end: string) {
  const [year, month, day] = start.split('-').map(Number) as [number, number, number]
  const cursor = new Date(0)
  cursor.setUTCHours(0, 0, 0, 0)
  cursor.setUTCFullYear(year, month - 1, day)

  const entries: string[] = []
  while (true) {
    const entry = day_string(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate())
    if (entry > end) {
      break
    }
    entries.push(entry)
    if (entry === end)
      break
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return entries
}

export function expand_month_range(start: string, end: string) {
  const [start_year, start_month] = start.split('-').map(Number) as [number, number]
  const [end_year, end_month] = end.split('-').map(Number) as [number, number]
  const end_index = end_year * 12 + end_month - 1
  const entries: string[] = []

  for (let index = start_year * 12 + start_month - 1; index <= end_index; index ++) {
    entries.push(month_string(Math.floor(index / 12), index % 12 + 1))
  }
  return entries
}
