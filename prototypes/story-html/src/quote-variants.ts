export const archiveQuoteVariants = ['info', 'warning', 'error', 'tip'] as const

export type ArchiveQuoteVariant = (typeof archiveQuoteVariants)[number]

export function isArchiveQuoteVariant(value: string | undefined): value is ArchiveQuoteVariant {
  return value !== undefined && (archiveQuoteVariants as readonly string[]).includes(value)
}
