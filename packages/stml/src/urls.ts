export type ArchiveDestinationKind = 'link' | 'file' | 'image' | 'cover' | 'media'

const forbiddenUrlChars = /[\s\p{Cc}\\<>]/u
const httpsOnly = ['https://']
const imageSources = ['https://', 'att://']
const authoredForms = new Map<string, readonly string[]>([
  ['a', ['https://', '#']],
  ['link-card', ['https://', 'att://', 'story://', 'legal://', '#']],
  ['file-card', ['att://']],
  ['image-card', imageSources],
  ['content-card', ['story://', 'legal://']],
  ['cover', imageSources],
])

export const archiveIframeProviders = [
  {
    id: 'bilibili',
    srcPrefix: 'https://player.bilibili.com/player.html',
    title: '哔哩哔哩',
    icon: 'stupig:wordmarks-bilibili',
    color: { light: '#fb7299', dark: '#fb7299', ink: '#fff' },
  },
] as const

export function archiveUrlForms(tag: string): readonly string[] {
  return authoredForms.get(tag) ?? httpsOnly
}

/** Check the author's address before resolving it into a browser URL such as /story/42. */
export function authoredArchiveUrl(value: string | undefined, tag: string): string | undefined {
  const form = value?.match(/^(https:\/\/(?=[^/])|(?:att|story|legal)(?:-id)?:\/\/|#)/i)?.[0].toLowerCase().replace('-id:', ':')
  return form && archiveUrlForms(tag).includes(form) ? value : undefined
}

/** Return the authored URL when the browser can use it for this kind of resource. */
export function nativeWebUrl(value: string | null | undefined, kind: ArchiveDestinationKind, allowLegacyProtocols = false): string | null {
  if (! value || forbiddenUrlChars.test(value) || value.startsWith('//'))
    return null
  if (allowLegacyProtocols && kind === 'link' && /^(?:mailto|tel):.+/i.test(value))
    return value
  try {
    const url = new URL(value, 'https://archive.invalid/')
    if ((url.protocol === 'https:' || (allowLegacyProtocols && url.protocol === 'http:')) && ! url.username && ! url.password)
      return value
  }
  catch { /* Invalid URLs render as a placeholder. */ }
  return null
}

export function archiveAttachmentRoute(pathname: string) {
  const path = decodeURIComponent(pathname).replace(/\/{2,}/gu, '/')
  return /^\/api\/links\/attachments\/([^/]+)\/?$/u.exec(path)?.[1]
}

export function matchArchiveIframe(value: string) {
  if (forbiddenUrlChars.test(value))
    return null
  // Compare the authored prefix before URL normalization can rewrite it.
  const [prefix] = value.split(/[?#]/, 1)
  const provider = archiveIframeProviders.find(entry => entry.srcPrefix === prefix)
  if (! provider)
    return null
  try {
    return { url: new URL(value).href, provider }
  }
  catch { /* Invalid URLs render as a placeholder. */ }
  return null
}

export function archiveIframeUrl(value: string): string | null {
  return matchArchiveIframe(value)?.url ?? null
}
