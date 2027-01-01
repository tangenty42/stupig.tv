import type { ContentAttachment } from '@shared/types/content'

import type { AttachmentUploadPick } from '../uploads/picks'
import { content_attachment_stml } from './drag'

/** Pending uploads retain a ticket, not a destroyed editor's callback closure. */
export function create_upload_completion_context() {
  let callbacks = new WeakMap<object, (attachment: ContentAttachment) => void>()
  let disposed = false
  function bind(callback: (attachment: ContentAttachment) => void) {
    const ticket = {}
    if (! disposed)
      callbacks.set(ticket, callback)
    return (attachment: ContentAttachment) => {
      const deliver = callbacks.get(ticket)
      callbacks.delete(ticket)
      deliver?.(attachment)
    }
  }
  function reset() {
    callbacks = new WeakMap()
  }
  return { bind, reset, dispose: () => {
    disposed = true
    reset()
  } }
}

/** Upload permission outlives the text lease. Recheck the original permit at insertion time. */
export function editor_uploads(picks: readonly AttachmentUploadPick[], insert: ((html: string, file?: ContentAttachment) => boolean) | null, permit: {
  current: () => boolean
  writable: () => boolean
  failed: () => void
  schedule?: (callback: () => void) => void
}) {
  let notified = false
  function on_landed(file: ContentAttachment) {
    if (! insert || ! permit.current())
      return
    const land = () => {
      if (! permit.current())
        return
      const html = content_attachment_stml(file, file.reference_id ?? file.id)
      if (html && permit.writable() && (file.id !== undefined || file.reference_id ? insert(html, file) : insert(html)))
        return
      if (! notified)
        permit.failed()
      notified = true
    }
    if (permit.schedule)
      permit.schedule(land)
    else
      land()
  }
  return picks.map(pick => ({ ... pick, on_landed }))
}
