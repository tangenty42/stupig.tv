import type { ArchiveKind } from './front-matter.ts'
import type { DisplayReference, IdReference } from './id-references.ts'

export const referenceLookupNameLimit = 512

export interface ReferenceEditorTarget extends Omit<DisplayReference, 'suffix'>, Pick<IdReference, 'id'> {
  key?: string
  /** Whether an edition in the policy picker is currently effective. */
  current?: boolean
  description?: string
  policy?: {
    kind?: 'agreement' | 'notice' | 'document' | 'sharing'
    current: boolean
    version?: number
    effective_at: string
    editing?: boolean
    scheduled?: string
  }
  url?: string
  folder?: boolean
  image?: boolean
  private?: boolean
  originalOnly?: true
}

export interface ReferenceEditorRequest {
  scope: string | null
  kind: ArchiveKind
  ids: Omit<IdReference, 'suffix'>[]
  names: (Omit<DisplayReference, 'suffix'> & { search?: boolean, entryId?: string })[]
}

export type ReferenceEditorLookup = (request: ReferenceEditorRequest) => Promise<{ ids: (ReferenceEditorTarget | null)[], names: ReferenceEditorTarget[][] }>
