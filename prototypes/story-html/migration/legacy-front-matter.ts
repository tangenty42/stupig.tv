import { front_matter_line_count } from '../../../server/shared/content-markdown-source.ts'

const legacyKeys = new Set(['title', 'label', 'time', 'desc', 'cover'])

export function readLegacyFrontMatter(markdown: string) {
  const lineCount = front_matter_line_count(markdown)
  const fields = new Map<string, string>()
  if (! lineCount)
    return { bodyFrom: 0, fields, valid: false }

  const lines = markdown.split('\n').slice(0, lineCount)
  const bodyFrom = Math.min(markdown.length, lines.join('\n').length + 1)
  let valid = true
  for (const line of lines.slice(1, - 1)) {
    if (! line.trim())
      continue
    const match = /^([a-z_]\w*)\s*:([\s\S]*)$/i.exec(line)
    const name = match?.[1]
    if (! name || ! legacyKeys.has(name) || fields.has(name)) {
      valid = false
      continue
    }
    fields.set(name, match[2]!.trim())
  }
  return { bodyFrom, fields, valid }
}

export function readLegacyCover(value: string) {
  const image = /^!\[([^\]]*)\]\(([^)\s]+)\)$/u.exec(value)
  const destination = image?.[2] ?? value
  if (! destination || /\s/u.test(destination) || (! image && /[[\]()]/u.test(destination)))
    return undefined
  return { destination, alt: image?.[1]?.trim() }
}
