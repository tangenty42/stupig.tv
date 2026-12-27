import type { ContentHtmlView } from '../content-html-view'
import type { WorkspaceReport } from '../content-workspace'
import type { ContentEventPrecision } from '../content/story-meta'

export type { ContentEventPrecision }
export type { ContentRating, ContentRatingInput, ContentRatingTier } from '../content/story-meta'
export { content_rating_tiers, pinned_label, rating_label, story_pinned, story_rating, story_rating_rank, unrated_content_rating } from '../content/story-meta'

export interface ContentStorySummary {
  title_revision?: number
  /** Public visit total, present on published list cards. */
  visit_total?: number
  id: number
  title: string
  /** Materialized front matter labels. Special tags use their presentation identifiers. */
  labels: string[]
  event_precision: ContentEventPrecision
  /** Empty when undated; otherwise 'YYYY-MM-DD' strings, using the first day for month precision. */
  event_dates: string[]
  created_at: string
  updated_at: string
  /** Plain-text description from the front matter, shown under the title. */
  desc: string | null
  /** Cover image link from the front matter (attachment file name or external URL). */
  cover: string | null
  /** Stored cover object's ETag; the read identity is carried separately by cover_url. */
  cover_version: string | null
  /** Same-origin, version-bound attachment read URL; null for external covers. */
  cover_url: string | null
  /** Public cover representation only, including a redaction's own dimensions/LQIP. */
  cover_image?: ContentAttachment['image']
}

export interface ContentAttachment {
  /** Authorized, version-bound presentation; absent for unreadable private files. */
  image?: { revision: number, width: number, height: number, lqip: string | null, has_original: boolean }
  has_redacted?: boolean
  /** This public file is the 删减版 of the private `<file_name>.good` in the same folder. */
  is_redaction?: boolean
  redacted_url?: string | null
  redacted_image?: ContentAttachment['image']
  /** Stable database identity; optional only for cached pre-journal payloads. */
  id?: number
  reference_id?: string
  file_name: string
  /** Derived from the file extension; null when unknown. */
  mime_type: string | null
  file_size: number
  is_image: boolean
  /** Even the automatic URL needs original-read permission. */
  original_only?: true
  /** Same-origin attachment read URL with a version-bound identity; null when unreadable. */
  url: string | null
  /** Effective privacy for this attachment, including inherited folder access. */
  is_private?: boolean
}

/** A directory download binds the displayed path to the selected file and its read URL version. */
export interface ContentAttachmentDownload {
  story_id: number
  file_name: string
  id: number
  version: string
  role: 'display' | 'original'
}

/** A viewer-scoped presentation. Editable source is only available from the draft endpoint. */
export interface ContentStoryBody extends ContentStorySummary {
  title_revision: number
  html: ContentHtmlView | null
  referenced_attachments: string[] | null
  has_private: boolean
  private_readable: boolean
  revision: number
  namespace_revision: number
  viewer_key: string
  representation_version: string
}

export interface ContentWorkspaceNode {
  system_folder?: 'current' | 'version'
  id: number
  parent_id: number
  name: string
  path: string
  kind: 'file' | 'folder'
  version: string
  frozen_at_version?: number | null
  attachment?: ContentAttachment
}

export interface ContentAttachmentWorkspace {
  attachments: ContentAttachment[]
  folders: string[]
  nodes?: ContentWorkspaceNode[]
  root_id?: number
  namespace_revision: number
  viewer_key: string
}

export interface ContentWorkspaceCommandResult extends WorkspaceReport {
  /** Final paths whose own declaration was removed but which still inherit private access. */
  still_inherited_private?: string[]
  workspace: ContentAttachmentWorkspace
}
