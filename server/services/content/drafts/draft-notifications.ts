import type { ContentKind } from '@shared/content/kinds'
import type { Connection } from 'mysql2/promise'
import { draft_resource } from '@server/lib/sync-channel'
import { enqueue_content_refresh } from '../sync-outbox.repository'

/** The id identifies the editable slot, even when a policy has no saved version yet. */
export function enqueue_draft_refresh(connection: Pick<Connection, 'execute'>, kind: ContentKind, change: { id?: string, list?: boolean }) {
  const resources = []
  if (change.id !== undefined)
    resources.push(draft_resource(kind, change.id))
  if (change.list)
    resources.push(draft_resource(kind))
  return enqueue_content_refresh(connection, resources)
}
