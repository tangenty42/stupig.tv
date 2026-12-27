interface ArchiveReferenceTarget {
  target: string
  key: string
  suffix: string
}

export type ArchiveReference = ArchiveReferenceTarget & (
  { scheme: 'att' | 'story' } | { scheme: 'legal', policyKey: string, version?: number }
)

export type ArchiveReferenceCheck = (reference: ArchiveReference, context: { tag: string, attribute: string }) => boolean | undefined

export function archiveProtocol(value: string): ArchiveReference['scheme'] | undefined {
  const scheme = /^(att|story|legal):/i.exec(value)?.[1]?.toLowerCase()
  if (scheme === 'att' || scheme === 'story' || scheme === 'legal')
    return scheme
}

const forbiddenNameChars = /["&<>/\\?#%\p{Cc}\p{Cs}]|[^\S ]/u
export const archiveAttachmentForbiddenNameChars = /["&<>/\\?#%:*|\p{Cc}\p{Cs}]|[^\S ]/gu
export const archiveReservedAttachmentBase = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export function validArchiveTitle(title: string): boolean {
  return title !== '' && ! title.startsWith(' ') && ! title.endsWith(' ') && ! forbiddenNameChars.test(title)
}

export function validArchiveAttachmentSegment(segment: string): boolean {
  archiveAttachmentForbiddenNameChars.lastIndex = 0
  return segment !== '' && ! /^[ .]|[ .]$/u.test(segment) && ! archiveAttachmentForbiddenNameChars.test(segment)
    && ! archiveReservedAttachmentBase.test(segment.split('.', 1)[0]!)
}

function attachmentSegments(target: string) {
  return target.replace(/\/$/u, '').split('/')
}

const legalTarget = /^([a-z][a-z0-9_]{1,47})(?:\/(?:latest|([1-9]\d{0,9})))?$/u

export function formatArchiveReference(scheme: ArchiveReference['scheme'], target: string): string | null {
  if (scheme === 'story')
    return validArchiveTitle(target) ? `story://${target}` : null
  if (scheme === 'legal')
    return parseArchiveReference(`legal://${target}`)?.target === target ? `legal://${target}` : null
  const segments = attachmentSegments(target)
  return segments.every(validArchiveAttachmentSegment) ? `att://${segments.join('/')}` : null
}

export function parseArchiveReference(value: string): ArchiveReference | null {
  const scheme = archiveProtocol(value)
  if (! scheme)
    return null
  if (value.slice(scheme.length, scheme.length + 3) !== '://')
    return null

  const payload = value.slice(scheme.length + 3)
  const suffixAt = payload.search(/[?#]/)
  const encoded = suffixAt < 0 ? payload : payload.slice(0, suffixAt)
  const suffix = suffixAt < 0 ? '' : payload.slice(suffixAt)
  if (/[\s\p{Cc}\\<>]/u.test(suffix))
    return null

  if (scheme === 'legal') {
    const match = legalTarget.exec(encoded)
    const version = match?.[2] === undefined ? undefined : Number(match[2])
    if (! match || suffix || (version !== undefined && version > 4_294_967_295))
      return null
    return { scheme, target: encoded, key: `legal://${encoded}`, suffix, policyKey: match[1]!, version }
  }

  let target: string
  try {
    if (scheme === 'att') {
      // Only a literal slash separates path segments. An encoded slash is invalid in a name.
      const segments = attachmentSegments(encoded).map(segment => decodeURIComponent(segment))
      if (! segments.every(validArchiveAttachmentSegment))
        return null
      target = segments.join('/')
    }
    else {
      target = decodeURIComponent(encoded)
      if (! validArchiveTitle(target))
        return null
    }
  }
  catch {
    return null
  }
  return { scheme, target, key: `${scheme}://${target.normalize('NFC').toLowerCase()}`, suffix }
}

/** The address is already escaped for use in a double-quoted attribute. */
export function attachmentCardMarkup(src: string, image: boolean) {
  return `<${image ? 'image' : 'file'}-card src="${src}" />`
}

export function attachmentGroupMarkup(items: readonly string[], carousel: boolean) {
  const cards = items.join('')
  return carousel && items.length > 1 ? `<carousel>${cards}</carousel>` : cards
}

export function canonicalArchiveReference(value: string): string | null {
  const reference = parseArchiveReference(value)
  return reference && `${reference.scheme}://${reference.target}${reference.suffix}`
}
