import type { ArchiveDocument } from '@stupig/stml'
import type { ArchiveDiagnosticCode } from '@stupig/stml/lint-codes'
import type { ReferenceOccurrence } from '@stupig/stml/reference-occurrences'
import type { ContentKind } from '../kinds'
import { allowsReferenceKind, attachmentQueryIssue, coverAccessProblem, crossKindReferenceMessage, hasLegalVersion, parseIdReference, referenceProtocol, requiresLegalVersion } from '@stupig/stml/id-references'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { attachment_mime_type } from '../attachment-path'

// content_references.destination is a MySQL TEXT column, including any query and fragment.
const maxDestinationBytes = 65_535

const encoder = new TextEncoder()

/** Local delete checks and persisted drafts must skip the same incomplete syntax. */
export function collect_id_references(source: string, document: ArchiveDocument, kind: ContentKind,
  strict?: { restore: boolean, reject: (occurrence: ReferenceOccurrence, code: ArchiveDiagnosticCode, message: string) => never }) {
  const reject = (occurrence: ReferenceOccurrence, code: ArchiveDiagnosticCode, message: string): [] => strict ? strict.reject(occurrence, code, message) : []
  const badRanges = new Set(document.diagnostics
    .filter(issue => issue.source === 'reference' && ['E41', 'E42', 'SE17', 'E44', 'SW03', 'W07', 'W08', 'SW04'].includes(issue.code ?? ''))
    .map(issue => `${issue.from}:${issue.to}`))
  // Recovery can expose a complete ID inside broken YAML, an unfinished opening tag
  // or a duplicate src. Walk these ranges once in source order alongside the IDs.
  const broken = ! strict
    ? document.diagnostics.filter(issue => issue.code === 'E06' || issue.code === 'E25' || issue.code === 'E37').sort((a, b) => a.from - b.from)
    : []
  // Match the metadata reader's last value when YAML keys are duplicated.
  const cover = ! strict ? document.frontMatter.fields.filter(field => field.name === 'cover').at(- 1) : undefined
  let range = 0
  return referenceOccurrences(source, document, true).flatMap((occurrence) => {
    if (! strict) {
      while (broken[range] && broken[range]!.to < occurrence.from)
        range ++
      if (broken[range] && broken[range]!.from <= occurrence.to)
        return []
      if (occurrence.context === 'cover' && cover && occurrence.from < cover.from)
        return []
    }
    const ref = parseIdReference(occurrence.destination)
    const scheme = ref?.scheme ?? referenceProtocol(occurrence.destination.trim())
    if (! strict?.restore && scheme && ! allowsReferenceKind(kind, scheme))
      return reject(occurrence, 'E41', crossKindReferenceMessage(kind))
    const issue = ! strict?.restore && attachmentQueryIssue(occurrence.destination)
    if (issue)
      return reject(occurrence, issue.code, issue.message)
    if (! ref || badRanges.has(`${occurrence.value.from}:${occurrence.value.to}`))
      return reject(occurrence, 'E45', '引用须使用有效的稳定 ID，请刷新编辑器后核对引用')
    if (! strict?.restore && encoder.encode(occurrence.destination).length > maxDestinationBytes)
      return reject(occurrence, 'E45', '引用地址过长，请缩短查询参数或锚点')
    if (occurrence.tag === 'content-card' && ref.scheme !== kind)
      return reject(occurrence, 'E41', `<content-card> 的 src 需要有效的 ${kind}:// 引用`)
    if (requiresLegalVersion(kind) && ref.scheme === 'legal' && ! hasLegalVersion(ref))
      return reject(occurrence, 'LE06', '协议正文中的协议引用需指定版号或 /latest')
    return [{ occurrence, ref }]
  })
}

export function attachment_reference_issue(occurrence: ReferenceOccurrence, kind: ContentKind,
  target: { folder: boolean, name: string, mime?: string | null, private?: boolean, originalOnly?: boolean }, restore = false) {
  if (target.folder && kind === 'legal' && ! restore && occurrence.context === 'link')
    return 'LE14'
  if (occurrence.context === 'cover') {
    const problem = coverAccessProblem(target.private, target.originalOnly)
    if (problem)
      return problem
  }
  if (target.folder)
    return occurrence.tag === 'file-card' || occurrence.tag === 'link-card' ? undefined : 'E46'
  if ((occurrence.context === 'media' || occurrence.context === 'cover') && ! (target.mime ?? attachment_mime_type(target.name))?.startsWith('image/'))
    return 'E46'
}
