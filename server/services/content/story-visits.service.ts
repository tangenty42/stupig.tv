import type { AuthUser } from '@server/types/auth'
import type { RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { db } from '@server/lib/db'
import { has_permission } from '@shared/permissions'

interface StoryVisitorRow extends RowDataPacket {
  total: string
  user_id: number
  username: string
  avatar_file: string | null
  avatar_version: string | null
  is_verified: number
  last_viewed_at: Date
}

const write_grant = { field: 'content_access', level: 'full' } as const
const eligible_visitor_sql = `u.is_admin = 0
  AND NOT COALESCE(JSON_TYPE(u.permissions) = 'ARRAY' AND JSON_CONTAINS(u.permissions, ?), 0)`

export async function list_story_visit_totals() {
  const [rows] = await db.execute<(RowDataPacket & { story_id: number, total: string })[]>(`
    SELECT visit.story_id, SUM(visit.visit_count) AS total
    FROM content_story_visits visit
    JOIN users u ON u.id = visit.user_id
    WHERE ${eligible_visitor_sql}
    GROUP BY visit.story_id
  `, [JSON.stringify(write_grant)])
  return new Map(rows.map(row => [row.story_id, Number(row.total)]))
}

export async function get_story_visitors(story_id: number, excluded_user_id: number | null) {
  // Apply current grants to existing visits as well as checking the actor at admission.
  // The JSON array check mirrors normalize_permission_grants for legacy values.
  // The presentation exclusion only affects the selected row. SUM includes all eligible accounts.
  const [rows] = await db.execute<StoryVisitorRow[]>(`
    SELECT SUM(visit.visit_count) OVER () AS total, visit.user_id, u.username, u.avatar_file, u.avatar_version, u.is_verified, visit.last_viewed_at
    FROM content_story_visits visit
    JOIN users u ON u.id = visit.user_id
    WHERE visit.story_id = ?
      AND ${eligible_visitor_sql}
    ORDER BY (visit.user_id <=> ?), visit.last_viewed_at DESC, visit.user_id DESC
    LIMIT 1
  `, [story_id, JSON.stringify(write_grant), excluded_user_id])
  const latest = rows[0]
  return {
    total: Number(latest?.total ?? 0),
    latest_user: latest && latest.user_id !== excluded_user_id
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

export async function record_story_visit(story_id: number, viewer: AuthUser | null) {
  if (viewer && ! has_permission(viewer, write_grant.field, write_grant.level)) {
    // Keep the existing account key during rollout so older instances still use the same row.
    const visitor_key = createHash('sha256').update('stupig:story-visit:v1:').update(`account:${viewer.id}`).digest()
    await db.execute(`
      INSERT INTO content_story_visits (story_id, visitor_key, user_id, last_viewed_at)
      SELECT id, ?, ?, UTC_TIMESTAMP(6) FROM content_stories WHERE id = ?
      ON DUPLICATE KEY UPDATE
        visit_count = visit_count + 1,
        last_viewed_at = GREATEST(last_viewed_at, UTC_TIMESTAMP(6))
    `, [visitor_key, viewer.id, story_id])
  }
  return get_story_visitors(story_id, viewer?.id ?? null)
}
