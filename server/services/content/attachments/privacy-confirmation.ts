import type { PrivacyItem } from '@shared/content-workspace'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { attachment_privacy_effects } from '@shared/content-workspace'

interface PrivacyRow { id: number, parent_id: number | null, file_name: string, is_folder: number, is_private: number }
export interface PrivacyReservation { [column: string]: unknown, id?: unknown, target_path?: unknown, source_attachment_id?: unknown, intent?: unknown }

/** Stored rows plus upload reservations; a replacing reservation moves its row to the target path. */
export function privacy_items(rows: readonly PrivacyRow[], reservations: readonly PrivacyReservation[]): PrivacyItem[] {
  const targets = new Map<number, { path: string, stored_private?: boolean }>()
  const uploads: PrivacyItem[] = []
  for (const reservation of reservations) {
    const intent = (typeof reservation.intent === 'string' ? JSON.parse(reservation.intent) : reservation.intent) as { purpose?: string, target_access?: 'public' | 'private' } | null | undefined
    const replacing = intent?.purpose === 'replace' ? reservation.source_attachment_id : undefined
    if (replacing) {
      // Adoption writes the reservation's access even when the old row was private.
      targets.set(Number(replacing), { path: String(reservation.target_path), stored_private: intent?.target_access ? intent.target_access === 'private' : undefined })
    }
    else {
      uploads.push({ id: `session:${String(reservation.id)}`, path: String(reservation.target_path), is_folder: false })
    }
  }
  return [
    ... rows.filter(row => row.parent_id !== 0 && row.file_name).map((row) => {
      const target = targets.get(Number(row.id))
      return { id: `row:${row.id}`, path: target?.path ?? row.file_name, is_folder: Boolean(row.is_folder), stored_private: target?.stored_private ?? Boolean(row.is_private) }
    }),
    ... uploads,
  ]
}

/** Runs after every conflict is resolved and the batch's effects are applied; see SID#2.4.4.LAW. */
export function require_privacy_confirmation(before: readonly PrivacyItem[], after: readonly PrivacyItem[], digest: string | undefined, confirmed_redactions?: ReadonlySet<string>, explicit_private_targets?: ReadonlyMap<string, boolean>) {
  const changes = attachment_privacy_effects(before, after, confirmed_redactions, explicit_private_targets)
  if (! changes.length)
    return
  const expected = createHash('sha256').update(JSON.stringify(changes)).digest('hex')
  if (digest !== expected) {
    throw new ApiError(409, '附件状态将改变，请确认', { code: 'PRIVACY_CONFIRMATION', details: {
      changes, total: changes.length, digest: expected,
    } })
  }
}
