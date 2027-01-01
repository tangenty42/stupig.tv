import { scanFrontMatter } from '@stupig/stml'

/** Body diagnostics must not invalidate the editor header. */
export function editor_front_matter(source: string) {
  const { status, bodyFrom } = scanFrontMatter(source)
  return status === 'complete' ? source.slice(0, bodyFrom).replace(/\r\n?/gu, '\n') : ''
}
