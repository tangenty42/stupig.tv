import type { Tree } from '@lezer/common'
import type { ArchiveDiagnostic } from './core.ts'
import type { FrontMatterBoundary } from './front-matter.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'
import { archiveHtmlParser } from './core.ts'
import { yamlComments } from './front-matter.ts'
import { archiveLintRules } from './lint-codes.ts'
import { literalTags } from './source-format.ts'
import { sourceLines } from './source-indent.ts'

const directive = /^suppress:\s*([EW]\d{2}(?:\s+[EW]\d{2})*)$/u
export const suppressionPrefix = /^\s*suppress:/u

/** Looks up the warning codes suppressed on the source line containing an offset. */
export type ArchiveSuppressions = (offset: number) => ReadonlySet<ArchiveDiagnosticCode> | undefined
const noSuppressions: ArchiveSuppressions = () => undefined

export function isArchiveWarningSuppressed(suppressions: ArchiveSuppressions | undefined, issue: Pick<ArchiveDiagnostic, 'code' | 'severity' | 'from' | 'suppressionFrom'>) {
  return issue.severity === 'warning' && !! issue.code && (suppressions?.(issue.suppressionFrom ?? issue.from)?.has(issue.code) ?? false)
}

/** Read directives from actual comments and assign each to the line containing `suppress:`. */
export function archiveSuppressions(source: string, frontMatter: FrontMatterBoundary, tree?: Tree): ArchiveSuppressions {
  if (! source.includes('suppress:'))
    return noSuppressions
  const { lineIndexAt } = sourceLines(source)
  const byLine = new Map<number, Set<ArchiveDiagnosticCode>>()

  function read(comment: string, from: number) {
    const list = directive.exec(comment.trim())?.[1]
    if (! list)
      return
    const line = lineIndexAt(from + comment.length - comment.trimStart().length)
    const codes = byLine.get(line) ?? new Set<ArchiveDiagnosticCode>()
    for (const code of list.split(/\s+/u)) {
      if (code.startsWith('W') && Object.hasOwn(archiveLintRules, code))
        codes.add(code as ArchiveDiagnosticCode)
    }
    if (codes.size)
      byLine.set(line, codes)
  }

  const { yamlFrom, yamlTo, bodyFrom } = frontMatter
  const yaml = source.slice(yamlFrom, yamlTo)
  if (yaml.includes('suppress:')) {
    for (const comment of yamlComments(yaml))
      read(comment.text, yamlFrom + comment.from)
  }

  if (source.includes('suppress:', bodyFrom)) {
    const html = tree ?? archiveHtmlParser.parse(source.slice(bodyFrom))
    html.iterate({
      enter({ name, node, from, to }) {
        if (name === 'Element') {
          const tagName = node.getChild('OpenTag')?.getChild('TagName')
          if (tagName && literalTags.has(source.slice(bodyFrom + tagName.from, bodyFrom + tagName.to).toLowerCase()))
            return false
        }
        else if (name === 'Comment') {
          const start = bodyFrom + from
          const end = bodyFrom + to
          if (source.startsWith('<!--', start) && source.startsWith('-->', end - 3))
            read(source.slice(start + 4, end - 3), start + 4)
        }
      },
    })
  }
  return byLine.size ? offset => byLine.get(lineIndexAt(offset)) : noSuppressions
}
