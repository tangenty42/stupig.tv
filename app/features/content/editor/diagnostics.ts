import type { ContentKind } from '@shared/content/kinds'
import type { EditorDiagnostics } from '../stml/editor/diagnostics'
import { legal_diagnostics } from '../kinds/legal/diagnostics'
import { story_diagnostics } from '../kinds/story/diagnostics'

export const editor_diagnostics = {
  story: story_diagnostics,
  legal: legal_diagnostics,
} satisfies Record<ContentKind, EditorDiagnostics>
