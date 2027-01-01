import type { ContentAttachment, ContentAttachmentWorkspace } from './content'

export interface ContentUploadCompletion {
  attachment_id: number
  attachment: ContentAttachment | null
  workspace: ContentAttachmentWorkspace
}

/** Scope-wide occupancy only; never carries another uploader's credentials or byte metadata. */
export interface ContentUploadReservation {
  id: string
  parent_id?: number
  path: string
  source_id?: number
}

export interface ContentUploadSession {
  id: string
  /** Durable publication identity; present only after adoption. */
  attachment_id?: number
  /** A completed-session query also supplies a freshly authorized workspace. */
  completion?: ContentUploadCompletion
  parent_id?: number
  source_id?: number
  purpose?: 'create' | 'replace'
  revision?: number
  scope_id?: number
  status: string
  /** The server has a merge receipt. Continue with seal without reading local bytes. */
  seal_pending?: true
  /** Present only when the stored image-edit intent overwrites its source. */
  image_overwrite?: true
  /** Present only when the image editor saves a separate attachment. */
  image_save_as?: true
  image_status?: string
  image_error?: string
  path: string
  size: number
  key: string | null
  upload_id: string | null
  part_size: number | null
  parts: { part_number: number, size: number, etag: string }[]
  target: { bucket: string, region: string, endpoint: string }
  object_etag: string | null
}

export interface ContentUploadPartGrant {
  url: string
  method: 'PUT'
  headers: { 'Content-Type': string, 'Content-MD5': string, 'Content-Length': string }
}
