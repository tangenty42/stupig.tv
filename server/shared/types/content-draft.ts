import type { z } from 'zod'
import type { draft_lease } from '../content-draft'

export type DraftLease = z.infer<typeof draft_lease>

export type DraftCommandKind = 'sync' | 'release' | 'publish' | 'reset' | 'delete'

export interface DraftCommand {
  id: string
  lease: DraftLease
  seq: number
  kind: DraftCommandKind
  source?: string
  expected_revision?: number
}

export type DraftFailure = 'lease_lost' | 'command_order' | 'snapshot_changed' | 'validation_failed'

export interface DraftReceipt {
  seq: number
  kind: DraftCommandKind
  ok: boolean
  error?: DraftFailure
  message?: string
  diagnostic_from?: number
  story_id?: number | null
  main_revision?: number
}

export interface ContentDraftSnapshot {
  id: string
  story_id: number | null
  source: string
  draft_revision: number
  namespace_revision: number
  title_revision: number
  published_main_revision: number | null
  unpublished_changes: boolean
  lease_epoch: number
  occupied: boolean
  owned: boolean
  lease_remaining_ms: number
  updated_at: string
  channel: string
}

export interface DraftResult {
  snapshot: ContentDraftSnapshot | null
  receipt?: DraftReceipt
}

export interface ContentDraftSummary {
  id: string
  story_id: number | null
  title: string
  updated_at: string
}
