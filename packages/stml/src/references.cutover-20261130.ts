export interface ArchiveReference {
  scheme: 'att' | 'content'
  target: string
  key: string
  suffix: string
}

export type ArchiveReferenceCheck = (reference: ArchiveReference, context: { tag: string, attribute: string }) => boolean | undefined

export function archiveProtocol(value: string): ArchiveReference['scheme'] | 'iframe' | undefined {
  const scheme = /^(att|content|iframe):/i.exec(value)?.[1]?.toLowerCase()
  if (scheme === 'att' || scheme === 'content' || scheme === 'iframe')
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

export function formatArchiveReference(scheme: ArchiveReference['scheme'], target: string): string | null {
  if (scheme === 'content')
    return validArchiveTitle(target) ? `content://${target}` : null
  const segments = attachmentSegments(target)
  return segments.every(validArchiveAttachmentSegment) ? `att://${segments.join('/')}` : null
}

export function parseArchiveReference(value: string): ArchiveReference | null {
  const scheme = archiveProtocol(value)
  if (scheme !== 'att' && scheme !== 'content')
    return null
  if (value.slice(scheme.length, scheme.length + 3) !== '://')
    return null

  const payload = value.slice(scheme.length + 3)
  const suffixAt = payload.search(/[?#]/)
  const encoded = suffixAt < 0 ? payload : payload.slice(0, suffixAt)
  const suffix = suffixAt < 0 ? '' : payload.slice(suffixAt)
  if (/[\s\p{Cc}\\<>]/u.test(suffix))
    return null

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

export function canonicalArchiveReference(value: string): string | null {
  const reference = parseArchiveReference(value)
  return reference && `${reference.scheme}://${reference.target}${reference.suffix}`
}
