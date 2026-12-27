import type { EditorDiagnostics } from '../../stml/editor/diagnostics'
import { parseArchiveForEditor } from '@stupig/stml/editor-archive'
import { isArchiveWarningSuppressed } from '@stupig/stml/lint-suppressions'

export const legal_diagnostics: EditorDiagnostics = ({ source, archive }) => {
  const parsed = archive ?? parseArchiveForEditor(source, { kind: 'legal' })
  return parsed.diagnostics.filter(issue => ! isArchiveWarningSuppressed(parsed.suppressions, issue))
}
