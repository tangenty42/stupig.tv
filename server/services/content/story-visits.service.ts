import type { AuthUser } from '@server/types/auth'
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { db } from '@server/lib/db'
import { has_permission } from '@shared/permissions'
import { admit_visit } from './anonymous-visits'

interface StoryVisitorRow extends RowDataPacket {
  total: number
  user_id: number | null
  username: string | null
  avatar_file: string | null
  avatar_version: string | null
  is_verified: number | null
  last_viewed_at: Date
}

const device_uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const write_grant = { field: 'content_access', level: 'full' } as const

const eligible_visitor_sql = `(visit.user_id IS NULL OR (
  u.is_admin = 0
  AND NOT COALESCE(JSON_TYPE(u.permissions) = 'ARRAY' AND JSON_CONTAINS(u.permissions, ?), 0)
))`

export async function list_story_visit_totals() {
  const [rows] = await db.execute<(RowDataPacket & { story_id: number, total: number })[]>(`
    SELECT visit.story_id, COUNT(*) AS total
    FROM content_story_visits visit
    LEFT JOIN users u ON u.id = visit.user_id
    WHERE ${eligible_visitor_sql}
    GROUP BY visit.story_id
  `, [JSON.stringify(write_grant)])
  return new Map(rows.map(row => [row.story_id, Number(row.total)]))
}

export async function get_story_visitors(story_id: number, excluded_user_id: number | null) {
  // Apply current grants to existing visits as well as checking the actor at admission.
  // The JSON array check mirrors normalize_permission_grants for legacy values.
  // The presentation exclusion only affects the selected row. COUNT still sees all eligible visits.
  const [rows] = await db.execute<StoryVisitorRow[]>(`
    SELECT COUNT(*) OVER () AS total, visit.user_id, u.username, u.avatar_file, u.avatar_version, u.is_verified, visit.last_viewed_at
    FROM content_story_visits visit
    LEFT JOIN users u ON u.id = visit.user_id
    WHERE visit.story_id = ?
      AND ${eligible_visitor_sql}
    ORDER BY (visit.user_id IS NULL OR visit.user_id <=> ?), visit.last_viewed_at DESC, visit.user_id DESC
    LIMIT 1
  `, [story_id, JSON.stringify(write_grant), excluded_user_id])
  const latest = rows[0]
  return {
    total: Number(latest?.total ?? 0),
    latest_user: latest?.user_id != null && latest.user_id !== excluded_user_id && latest.username != null
      ? {
          id: latest.user_id,
          username: latest.username,
          avatar_file: latest.avatar_file,
          avatar_version: latest.avatar_version,
          is_verified: Boolean(latest.is_verified),
          last_viewed_at: latest.last_viewed_at.toISOString(),
        }
      : null,
  }
}

async function record_anonymous(story_id: number, visitor_key: Buffer, source: string | null) {
  const [existing] = await db.execute<ResultSetHeader>(`
    UPDATE content_story_visits SET last_viewed_at = GREATEST(last_viewed_at, UTC_TIMESTAMP(6))
    WHERE story_id = ? AND visitor_key = ?
  `, [story_id, visitor_key])
  if (existing.affectedRows || ! source)
    return

  await admit_visit(source, story_id, visitor_key.toString('hex'), async () => {
    try {
      const [result] = await db.execute<ResultSetHeader>(`
        INSERT INTO content_story_visits (story_id, visitor_key, user_id, last_viewed_at)
        SELECT id, ?, NULL, UTC_TIMESTAMP(6) FROM content_stories WHERE id = ?
      `, [visitor_key, story_id])
      return result.affectedRows === 1
    }
    catch (error) {
      // Another network may have inserted this device since the UPDATE.
      if (error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY')
        return false
      throw error
    }
  })
}

export async function record_story_visit(story_id: number, viewer: AuthUser | null, identity_token: string | undefined, source: string | null) {
  if (! has_permission(viewer, write_grant.field, write_grant.level)) {
    const identity = viewer
      ? `account:${viewer.id}`
      : identity_token && device_uuid.test(identity_token) ? `device:${identity_token.toLowerCase()}` : null
    if (identity) {
      // The device cookie is a random UUID. A purpose-specific hash keeps the
      // authentication/OTP identifier out of the visit table and its backups.
      const visitor_key = createHash('sha256').update('stupig:story-visit:v1:').update(identity).digest()
      if (! viewer) {
        await record_anonymous(story_id, visitor_key, source)
      }
      else {
        await db.execute(`
          INSERT INTO content_story_visits (story_id, visitor_key, user_id, last_viewed_at)
          SELECT id, ?, ?, UTC_TIMESTAMP(6) FROM content_stories WHERE id = ?
          ON DUPLICATE KEY UPDATE last_viewed_at = GREATEST(last_viewed_at, UTC_TIMESTAMP(6))
      `, [visitor_key, viewer.id, story_id])
      }
    }
  }
  return get_story_visitors(story_id, viewer?.id ?? null)
}
