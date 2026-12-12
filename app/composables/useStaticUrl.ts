const attachment_route = '/api/links/attachments/'

export function useStaticUrl() {
  const base = useRuntimeConfig().public.oss.buckets.public.publicBaseUrl.replace(/\/+$/, '')

  return (address: string | null) => {
    if (! address || /[\s\p{Cc}\\]/u.test(address) || address.startsWith('//'))
      return ''
    if (/^https?:\/\//i.test(address) || address.startsWith('#'))
      return address

    const match = /^(oss|public):\/\//.exec(address)
    const scheme = match?.[1]
    if (! scheme && /^[a-z][\w+.-]*:/i.test(address))
      return ''
    const path = match ? address.slice(match[0].length) : address.replace(/^\//, '')
    const pathname = path.split(/[?#]/, 1)[0]!
    if (pathname.startsWith('/') || /%(?:2f|5c)/i.test(pathname) || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(pathname))
      return ''
    if (scheme === 'public' || (! scheme && (address.startsWith(attachment_route) || pathname.startsWith('imgs/'))))
      return `/${path}`

    if (pathname.startsWith('content/')) {
      const id = pathname.slice('content/'.length)
      const suffix = path.slice(pathname.length)
      // Content references identify an attachment revision. The existing route
      // resolves the object and checks access before issuing an ESA signature.
      if (scheme !== 'oss' || ! /^[1-9]\d*$/.test(id) || ! suffix.startsWith('?'))
        return ''
      const version = new URLSearchParams(suffix.split('#', 1)[0]).get('version')
      return version ? `${attachment_route}${id}${suffix}` : ''
    }
    if (scheme === 'oss' && ! /^(?:assets|avatar)\/[^/]/.test(pathname))
      return ''
    return `${base}/${path}`
  }
}
